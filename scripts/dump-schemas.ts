import { zodToJsonSchema } from "zod-to-json-schema";
import { queryInputSchema } from "../src/tools/query.js";
import { createInputSchema, updateInputSchema, deleteInputSchema } from "../src/tools/records.js";
import { apexExecuteInputSchema } from "../src/tools/apex.js";
import { createFieldInputSchema, createObjectInputSchema, deleteFieldInputSchema } from "../src/tools/metadata.js";

const schemas = {
  query: queryInputSchema,
  "records.create": createInputSchema,
  "records.update": updateInputSchema,
  "records.delete": deleteInputSchema,
  "apex.execute": apexExecuteInputSchema,
  "metadata.createField": createFieldInputSchema,
  "metadata.createObject": createObjectInputSchema,
  "metadata.deleteField": deleteFieldInputSchema,
};

for (const [name, s] of Object.entries(schemas)) {
  const json = zodToJsonSchema(s, { target: "jsonSchema7", $refStrategy: "none" });
  console.log(`=== ${name} ===`);
  console.log(JSON.stringify(json, null, 2));
  console.log();
}
