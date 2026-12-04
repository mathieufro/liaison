// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for document templates and their rules
// (routes.ts, rules-routes.ts): the templates list and one template, its archive
// and a filled preview, the rules that pick a record's templates, and the record
// types a template can be filled from. A template's body is edited on the web
// (the apps read it). Answers are read off db/schema/kernel (the template and
// rule rows), preview.ts (SavedTemplatePreview, its bytes as base64) and
// print.ts (PrintBlank).
//
// A template's `body`, `fields` and `mapping`, and a rule's `when`, are open
// objects on the wire (their shapes are validated where they are written).
import { z } from "zod"
import {
  type NativeRouteContract,
  nativeTimestamp,
  registerNativeRoute,
} from "~/lib/native-contract"

const timestamp = nativeTimestamp
const open = z.record(z.string(), z.unknown())

const templateFields = {
  id: z.string(),
  name: z.string(),
  kind: z.enum(["pdf_form", "rich_text"]),
  recordType: z.string().nullable(),
  fileId: z.string().nullable(),
  fields: z.array(open),
  mapping: open,
  enabled: z.boolean(),
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  archivedAt: timestamp.nullable(),
}
/** A template in the list (without its body). */
const templateListItem = z.object(templateFields)
/** A template read on its own, with its body (a rich-text template's blocks). */
const template = z.object({ ...templateFields, body: open.nullable() })

const rule = z.object({
  id: z.string(),
  recordType: z.string(),
  name: z.string(),
  when: open,
  templateIds: z.array(z.string()),
  note: z.string().nullable(),
  enabled: z.boolean(),
  createdBy: z.string().nullable(),
  updatedBy: z.string().nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
})

/** A rule's fields as the apps send them (rules-store.ts validates the full rules). */
const ruleWriteFields = {
  recordType: z.string(),
  name: z.string(),
  when: open,
  templateIds: z.array(z.string()),
  note: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
}

function route(c: Omit<NativeRouteContract, "auth">) {
  registerNativeRoute({ ...c, auth: "bearer" })
}

const id = z.object({ id: z.uuid() })

route({
  method: "GET",
  path: "/api/document-templates",
  operationId: "listDocumentTemplates",
  summary: "The workspace's document templates (by record type or kind).",
  query: z.object({
    recordType: z.string().optional(),
    kind: z.enum(["pdf_form", "rich_text"]).optional(),
  }),
  response: z.array(templateListItem),
})

route({
  method: "GET",
  path: "/api/document-templates/:id",
  operationId: "getDocumentTemplate",
  summary: "One template with its body.",
  pathParams: id,
  response: template,
})

route({
  method: "POST",
  path: "/api/document-templates/:id/archive",
  operationId: "archiveDocumentTemplate",
  summary: "Archives a template.",
  pathParams: id,
  response: template,
})

route({
  method: "POST",
  path: "/api/document-templates/:id/preview",
  operationId: "previewDocumentTemplate",
  summary:
    "The template filled from a record (`recordId`) or sample values: the PDF (base64) and the fields left blank.",
  pathParams: id,
  requestBody: z.object({ recordId: z.string().min(1).max(200).optional() }).strict(),
  response: z.object({
    templateId: z.string(),
    filename: z.string(),
    byteSize: z.number().int(),
    blanks: z.array(
      z.object({ field: z.string(), label: z.string(), path: z.string().optional() }),
    ),
    sample: z.boolean(),
    pdfBase64: z.string(),
  }),
})

route({
  method: "GET",
  path: "/api/document-template-rules",
  operationId: "listDocumentTemplateRules",
  summary: "The rules that pick a record's templates (`recordType` narrows them).",
  query: z.object({ recordType: z.string().optional() }),
  response: z.array(rule),
})

route({
  method: "GET",
  path: "/api/document-template-rules/:id",
  operationId: "getDocumentTemplateRule",
  summary: "One rule.",
  pathParams: id,
  response: rule,
})

route({
  method: "POST",
  path: "/api/document-template-rules",
  operationId: "createDocumentTemplateRule",
  summary: "Creates a rule: when a record matches, these templates are offered.",
  requestBody: z.object(ruleWriteFields),
  status: 201,
  response: rule,
})

route({
  method: "PATCH",
  path: "/api/document-template-rules/:id",
  operationId: "updateDocumentTemplateRule",
  summary: "Changes a rule.",
  pathParams: id,
  requestBody: z.object(ruleWriteFields).partial(),
  response: rule,
})

route({
  method: "DELETE",
  path: "/api/document-template-rules/:id",
  operationId: "deleteDocumentTemplateRule",
  summary: "Deletes a rule (the deleted rule is the answer).",
  pathParams: id,
  response: rule,
})

route({
  method: "GET",
  path: "/api/documents/record-types",
  operationId: "listDocumentRecordTypes",
  summary: "The record types a template can be filled from, and their fields.",
  response: z.array(
    z.object({
      app: z.string(),
      entity: z.string(),
      recordType: z.string(),
      label: z.string(),
      fields: z.array(
        z.object({
          path: z.string(),
          label: z.string(),
          type: z.string(),
          repeat: z.string().optional(),
        }),
      ),
    }),
  ),
})

// The typed host calls of an add-on's frame in the native apps (`listDocumentTemplates`,
// `printDocuments`), the same routes the web host answers them with (host-app-calls.ts).

route({
  method: "GET",
  path: "/api/documents/templates",
  operationId: "listRecordDocumentTemplates",
  summary: "The enabled templates of one app's record type (`app`, `entity`).",
  query: z.object({ app: z.string(), entity: z.string() }),
  response: z.array(templateListItem),
})

route({
  method: "POST",
  path: "/api/documents/print",
  operationId: "printRecordDocuments",
  summary: "Fills templates from one app record into new files (and one merged PDF when `merge`).",
  requestBody: z
    .object({
      app: z.string(),
      entity: z.string(),
      recordId: z.string().min(1).max(200),
      templateIds: z.array(z.string()).min(1),
      merge: z.boolean().optional(),
    })
    .strict(),
  response: z.object({ files: z.array(open), merged: open.nullable() }),
})
