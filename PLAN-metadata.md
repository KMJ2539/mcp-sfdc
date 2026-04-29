# Metadata Tooling 확장 Plan (delete 제외)

## 0. 목표와 비목표

**목표**: 현재 `createObject` / `createField` / `createField+grantFls` 3종에 머물러 있는 메타데이터 도구를, "조회 → 수정 → 권한 → 번들 배포" 4축으로 확장한다.

**비목표 (이번 plan에서 제외)**:
- 모든 `delete*` 계열 (`deleteObject`, `deleteField`, `destructiveChanges.xml` 포함)
- 본 MCP의 인증/감사/오류 처리 구조 변경 — 기존 `tool()` / `appendAudit()` / `confirm` 패턴을 그대로 따른다

**기존 구조 전제 (재사용)**:
- 모든 write 도구는 `confirm=false`이면 dry-run, `true`이면 실행 + `appendAudit`
- `MetadataResult { mode, operation, preview, result?, fls? }` 반환 형태 유지
- `apiName` 정규식과 zod 스키마 컨벤션 유지
- jsforce `conn.metadata.*` API 사용

---

## 1. 단계 구성 (의존도 순)

| Phase | 그룹 | 도구 | 우선순위 이유 |
|---|---|---|---|
| 1 | Read/Describe | `metadata.describeObject`, `metadata.describeGlobal`, `metadata.listFields` | 변경 전 현재 상태를 LLM이 알아야 안전. 이게 없으면 update가 추측 기반이 됨 |
| 2 | Update (in-place 수정) | `metadata.updateField`, `metadata.updateObject`, `metadata.addPicklistValues` | `delete+create` 우회로 인한 데이터 손실 방지 |
| 3 | Permission (정밀 FLS) | `metadata.grantFieldFls`, `metadata.grantObjectPerms`, `metadata.upsertPermissionSet` | 현재 "all profiles" 일괄만 가능. PermSet/특정 Profile만 부여 시나리오 필요 |
| 4 | Adjacent Metadata | `metadata.upsertValidationRule`, `metadata.upsertRecordType`, `metadata.upsertLayoutAssignment`, `metadata.upsertListView`, `metadata.upsertCustomLabel` | Object/Field 만들고 끝나지 않음 — 보통 ValidationRule/RecordType까지 묶여서 옴 |
| 5 | Code Metadata | `metadata.upsertApexClass`, `metadata.upsertApexTrigger`, `metadata.upsertFlow` | Apex/Flow 배포 (`apex.execute`와 다름 — 영구 클래스 등록) |
| 6 | Bundle Deploy | `metadata.deploy`, `metadata.retrieve`, `metadata.validateDeploy` | 의존성 있는 메타 묶음을 원자적 배포. Phase 1~5의 상위 호환 |

각 Phase는 **독립적으로 출시 가능**하다. Phase 6는 1~5를 대체할 수 있지만, 단순 케이스에서는 1~5의 단발 호출이 더 빠르고 LLM이 다루기 쉬워서 둘 다 유지한다.

---

## 2. Phase별 설계

### Phase 1 — Read/Describe (read-only, audit 불필요)

**파일**: `src/tools/metadata-describe.ts` (신규)

#### `metadata.describeObject`
- input: `{ sobject: string, includeChildRelationships?: boolean }`
- 구현: `conn.sobject(sobject).describe()` (Tooling이 아닌 일반 describe)
- output: `{ name, label, custom, sharingModel?, fields: [{name, type, length, picklistValues?, ...}], childRelationships? }`
- `isWrite: false` — confirm/audit 불필요

#### `metadata.describeGlobal`
- input: `{ filter?: { customOnly?: boolean, namePattern?: string } }`
- 구현: `conn.describeGlobal()` + 클라이언트 필터
- output: `{ sobjects: [{name, label, custom, queryable, createable}] }`
- 토큰 절약을 위해 기본 필드만 반환, 필터 옵션 제공

#### `metadata.listFields` (얇은 편의 도구)
- input: `{ sobject, namePattern? }`
- 구현: describeObject 결과에서 fields만 슬림하게
- 이유: describeObject 풀 응답이 크기 때문에 자주 쓰이는 형태를 분리

**테스트 포인트**: 표준 객체(Account), 커스텀 객체(가짜 이름 → 명확한 에러), 큰 응답 토큰 사이즈

---

### Phase 2 — In-place Update

**파일**: `src/tools/metadata.ts` (확장)

#### `metadata.updateField`
- input: `createFieldInputSchema`와 동일 + `confirm`
- 구현: **read-modify-write 패턴 필수**
  1. `conn.metadata.read("CustomField", `${sobject}.${fullName}`)` 으로 현 메타 fetch
  2. 입력으로 들어온 필드만 머지 (undefined 필드는 기존값 보존)
  3. `conn.metadata.update("CustomField", merged)`
- **위험 처리**:
  - `type` 변경은 명시적 차단 (일부 type은 데이터 손실 → 별도 `metadata.convertField`를 향후 분리)
  - `length` 축소는 dry-run 시 경고 표시
- preview에 `before` / `after` diff 포함

#### `metadata.updateObject`
- input: `{ fullName, label?, pluralLabel?, sharingModel?, description?, confirm }`
- 구현: read-modify-write 동일 패턴
- `sharingModel` 변경은 강력한 부수효과 → preview에 영향 받는 sObject 수 표시 (선택적)

#### `metadata.addPicklistValues`
- input: `{ sobject, fullName, values: [{ value, label?, default?: false }], confirm }`
- 이유: 전체 picklist 교체보다 add가 압도적으로 흔함. update로 하면 기존 값 유실 위험
- 구현: read → 기존 valueSet에 append → update
- 중복 값은 자동 dedup, dry-run에 추가될 값만 표시

**리스크**: jsforce `metadata.read`는 단건당 호출 → bulk read 패턴이 필요하면 Phase 6의 retrieve 활용

---

### Phase 3 — 정밀 권한 부여

**파일**: `src/tools/metadata-fls.ts` (확장) + `src/tools/metadata-permissions.ts` (신규)

기존 `grantFieldFlsToAllProfiles` / `grantObjectPermsToAllProfiles`는 내부 헬퍼로 유지하고, **공개 도구**를 추가:

#### `metadata.grantFieldFls`
- input:
  ```ts
  {
    field: "Account.Foo__c",
    targets: { profiles?: string[], permissionSets?: string[], allProfiles?: boolean },
    permission: { readable: boolean, editable: boolean },
    confirm
  }
  ```
- 구현: 기존 `grantFieldFlsToAllProfiles`를 일반화 — 대상 PermSet도 동일한 `fieldPermissions` 메타 사용
- output: 기존 `FlsGrantSummary` (profile/permset 구분 필드 추가)

#### `metadata.grantObjectPerms`
- input: 위와 동일 모양 + `permission: { allowRead, allowCreate, allowEdit, viewAllRecords?, modifyAllRecords? }` (delete 제외 — 본 plan 범위)
- 구현: 기존 `grantObjectPermsToAllProfiles` 일반화

#### `metadata.upsertPermissionSet`
- input: `{ fullName, label, description?, fieldPermissions?, objectPermissions?, userPermissions?: string[], confirm }`
- 구현:
  - 존재 확인: `metadata.read("PermissionSet", fullName)`
  - 없으면 `create`, 있으면 `update` (기존 권한과 머지 — 기본 머지, `replace: true` 옵션 시 덮어쓰기)
- 이유: 현재는 Profile만 만지고 있는데, 신규 권한은 PermSet에 모으는 게 SF 모범 사례

---

### Phase 4 — 인접 메타데이터 (선언형)

**파일**: `src/tools/metadata-declarative.ts` (신규)

모두 동일한 `upsert` 패턴: read → exists면 update, 없으면 create.

#### `metadata.upsertValidationRule`
- input: `{ sobject, fullName, errorConditionFormula, errorMessage, errorDisplayField?, active?: true, description?, confirm }`
- type: `ValidationRule`, fullName 형식 `Sobject.RuleName`

#### `metadata.upsertRecordType`
- input: `{ sobject, fullName, label, active?: true, description?, businessProcess?, confirm }`
- type: `RecordType`

#### `metadata.upsertLayoutAssignment`
- input: `{ sobject, profile, recordType?, layout, confirm }`
- type: `Profile` (layoutAssignments 머지)
- 구현: Phase 3 PermissionSet 패턴과 동일 — 해당 Profile read → layoutAssignments 머지

#### `metadata.upsertListView`
- input: `{ sobject, fullName, label, filterScope: "Everything"|"Mine"|..., columns: string[], filters?: [{field, operation, value}], confirm }`
- type: `ListView`

#### `metadata.upsertCustomLabel`
- input: `{ fullName, value, language?: "en_US", categories?: string, shortDescription?, confirm }`
- type: `CustomLabel`

각 도구의 dry-run 출력에는 `before`/`after` 메타 모두 표시.

---

### Phase 5 — Code Metadata 배포

**파일**: `src/tools/metadata-code.ts` (신규)

`apex.execute` (Anonymous Apex 1회 실행)와 본질적으로 다름 — **영구 클래스/트리거 등록**.

#### `metadata.upsertApexClass`
- input: `{ fullName, body: string, apiVersion?: "60.0", status?: "Active", confirm }`
- 구현: Tooling API 권장 — `conn.tooling.sobject("ApexClass").create(...)` 또는 update
  - 존재 확인: `SELECT Id, Body FROM ApexClass WHERE Name = :fullName`
  - 있으면 `ApexClassMember` + `MetadataContainer` 패턴 (jsforce `tooling` 헬퍼)
  - 없으면 create
- **테스트 커버리지 검증은 본 도구 범위 외** — 별도 `apex.runTests` 도구로 (out of scope)

#### `metadata.upsertApexTrigger`
- input: `{ fullName, sobject, body, apiVersion?, status?: "Active", confirm }`
- 구현: 위와 동일, type만 `ApexTrigger`

#### `metadata.upsertFlow`
- input: `{ fullName, definition: object | string }` — Flow Metadata XML/JSON 직접
- 구현: `metadata.create/update("Flow", ...)`
- 주의: Flow는 활성 버전 vs 새 버전 의미가 미묘 → dry-run에 "신규 버전 생성" 명시

**리스크**: Apex 코드 배포 실패 시 컴파일 에러 메시지 보존이 중요. error 핸들링에서 `result.errors`의 line/column 정보를 preserve.

---

### Phase 6 — 번들 Deploy/Retrieve

**파일**: `src/tools/metadata-deploy.ts` (신규)

여러 메타데이터를 원자적으로 배포. Phase 1~5의 상위 호환.

#### `metadata.deploy`
- input:
  ```ts
  {
    components: Array<{
      type: "CustomObject" | "CustomField" | "ValidationRule" | "ApexClass" | ...,
      fullName: string,
      metadata: object,  // 또는 xml: string
    }>,
    options?: {
      checkOnly?: boolean,         // = validate-only
      runTests?: string[],         // 테스트 클래스명
      testLevel?: "NoTestRun" | "RunSpecifiedTests" | "RunLocalTests" | "RunAllTestsInOrg",
      rollbackOnError?: true,
      ignoreWarnings?: false,
    },
    confirm
  }
  ```
- 구현:
  1. components를 메모리에서 zip 패키지로 빌드 (`package.xml` + 각 메타 XML)
  2. `conn.metadata.deploy(zipBuffer, options)` → deployId
  3. `conn.metadata.checkDeployStatus(deployId, true)` 폴링 (최대 N분)
  4. 결과 normalize
- output: `{ deployId, status, numberComponentsTotal, numberComponentErrors, componentSuccesses, componentFailures, runTestResult? }`
- 의존성: `archiver` 또는 `jszip` 추가 필요 (package.json 수정)

#### `metadata.validateDeploy`
- 동일 입력, `checkOnly: true` 강제. 별도 도구로 분리하면 LLM이 검증 의도를 명시적으로 표현 가능.

#### `metadata.retrieve`
- input: `{ types: Array<{name: string, members: string[]}>, apiVersion?: "60.0" }`
- 구현: `conn.metadata.retrieve(...)` → unzip → 텍스트 메타들 반환
- output: `{ files: [{ path, content }] }`
- 토큰 폭발 위험 → `members` 길이 제한 (예: 50개) 강제

---

## 3. 횡단 관심사

### 3.1 dry-run 일관성
- Phase 2/3/4/5의 모든 update/upsert 도구는 dry-run에 **diff** 표시 (`before` / `after` / `changed: string[]`)
- diff 유틸리티를 `src/tools/_diff.ts`로 분리 — 단순 키별 비교

### 3.2 에러 메시지 표준화
현재 `index.ts`의 에러 핸들링은 `errorCode + message`만 표시. Metadata API는 component-level 에러가 풍부 → 도구 내부에서 unwrap한 `componentFailures`를 result에 항상 포함시킨다 (성공해도 warning 있을 수 있음).

### 3.3 Audit 로그 확장
현재 `appendAudit`은 input/result 통째로 직렬화. Phase 5/6에서 Apex `body`가 거대 → `body` 필드는 hash + length로 치환하는 옵션 (선택). 본 plan에서는 **그대로 저장**으로 시작하고, 로그 사이즈 문제 생기면 후속.

### 3.4 API 버전
현재 코드 곳곳에 `"60.0"` 하드코딩. 환경변수 `SFDC_MCP_API_VERSION` 도입 → 모든 metadata 호출에서 참조. 기본값 60.0.

### 3.5 confirm 디폴트 정책
- Phase 1: confirm 없음 (read-only)
- Phase 2~6: 기존과 동일 — 기본 dry-run, `confirm=true` 필요
- Phase 6의 `validateDeploy`는 **checkOnly이지만 deploy API 자체는 호출**되므로 여전히 confirm=true 필수 (org에 deploy attempt 기록이 남기 때문)

---

## 4. 코드 변경 요약

| 파일 | 변경 |
|---|---|
| `src/tools/metadata-describe.ts` | 신규 — Phase 1 |
| `src/tools/metadata.ts` | `updateField`, `updateObject`, `addPicklistValues` 추가 |
| `src/tools/metadata-fls.ts` | 공개 grant 도구로 일반화 |
| `src/tools/metadata-permissions.ts` | 신규 — `upsertPermissionSet` |
| `src/tools/metadata-declarative.ts` | 신규 — Phase 4 |
| `src/tools/metadata-code.ts` | 신규 — Phase 5 |
| `src/tools/metadata-deploy.ts` | 신규 — Phase 6 |
| `src/tools/_diff.ts` | 신규 — diff 헬퍼 |
| `src/index.ts` | 도구 import + `TOOLS` 배열에 등록 |
| `package.json` | `jszip` (또는 `archiver`) 추가 — Phase 6에서만 필요 |

총 신규 도구 수: **~20개** (Phase 1: 3, 2: 3, 3: 3, 4: 5, 5: 3, 6: 3)

---

## 5. 검증 전략

각 Phase 완료 시:
1. **Build**: `npm run build` — 타입 통과
2. **Dry-run smoke**: 각 도구를 `confirm=false`로 호출 → preview 형태 점검
3. **실 org 테스트** (scratch org 권장):
   - Phase 1: 표준 + 커스텀 객체 describe
   - Phase 2: 기존 필드 label 변경 → 다시 원복
   - Phase 3: 신규 PermSet 만들고 필드 권한 부여 → 검증 후 PermSet은 수동 정리 (delete 도구 없음)
   - Phase 4: ValidationRule upsert → 의도적으로 위반하는 record 생성 시도 (records.create)
   - Phase 5: 작은 ApexClass 배포 → tooling SOQL로 존재 확인
   - Phase 6: Phase 1~5에서 만든 메타들을 retrieve로 회수 → 일치 확인

`vitest`는 단위 테스트 (메타 빌더 함수)에만 사용. 실제 metadata 호출은 통합 테스트로 별도 (out of scope or scratch-org-tagged).

---

## 6. 오픈 질문 (구현 전 확정 필요)

1. **PermissionSet 머지 전략**: Phase 3 `upsertPermissionSet`에서 기존 권한과의 충돌 시 — 머지(권한 추가만) vs 덮어쓰기 vs 입력에 명시된 항목만 교체 — 어느 것을 기본으로?
   - 추천: **머지** (안전), `replace: true` 옵션으로 덮어쓰기 허용
2. **Phase 6 zip 라이브러리**: `jszip` (순수 JS, 작음) vs `archiver` (스트리밍, 큼) — 추천 `jszip`
3. **Apex 클래스 update 방식**: Tooling API의 `MetadataContainer` 패턴은 복잡 → 단순히 Metadata API `update("ApexClass", ...)` 사용해도 충분한가? (테스트 필요)
4. **API 버전 환경변수 도입 시점**: Phase 1과 함께? 아니면 Phase 6에서 한번에?
5. **describeGlobal의 토큰 사이즈**: 보통 1500개+ sObject → 기본 응답에 어떤 필드까지 포함할지 (현재 plan: name/label/custom/queryable/createable)

---

## 7. 단계별 출시 권장 순서

1. **Phase 1 단독 출시** — 가장 위험 적고, 다른 Phase의 전제. (1~2일)
2. **Phase 2 + 3** 함께 — 사용자가 "필드 만들고 권한 부여 + 라벨 수정"을 한 흐름으로 자주 원함. (3~4일)
3. **Phase 4** — 선언형 메타. 독립적. (3~4일)
4. **Phase 5** — Apex/Flow 배포. 위험 큼, 별도 출시. (2~3일)
5. **Phase 6** — 번들 deploy. 가장 큰 변경, 가장 마지막. (4~5일)

총 추정: **~3주** (1인 기준, scratch org 테스트 포함).
