import type {
  EmitContext,
  Model,
  Namespace,
  Program,
} from "@typespec/compiler";
import { emitFile, resolvePath } from "@typespec/compiler";
import {
  $onEmit as emitJsonSchema,
  findBaseUri,
  getId,
} from "@typespec/json-schema";
import { allBlocks, type Block } from "./model.js";
import { type PublishedForm, resolveForms } from "./forms.js";
import { reportDiagnostic } from "./lib.js";
import { blockSchemaRef } from "./decorators/index.js";
import {
  emitModelOverlay,
  emitSchemaOverlay,
  type OwnsDefinition,
} from "./emitters/overlay.js";
import { emitBlockUi } from "./emitters/block-ui.js";
import { emitLayoutUi } from "./emitters/layout-ui.js";
import {
  dropReadOnlyEnablement,
  inheritEnablement,
  wrapVisibility,
} from "./emitters/rules.js";
import { resolveLayout } from "./layout.js";
import { emitBlockIndex } from "./emitters/block-index.js";
import { Casing, type PropertyCasing } from "./casing.js";

export interface FormSpecOptions {
  /**
   * Optional base URI to make `$id` and `$ref` absolute. Omitted by default: where
   * the artifacts are hosted is a per-consumer decision, and a block's identity is
   * its `@Meta.question.id`, not its URI.
   */
  "base-uri"?: string;
  /**
   * How a property's TypeSpec name is written in every artifact: `preserve` (the default)
   * keeps it, `snake` converts `firstName` to `first_name`. String paths in decorators are
   * still written in TypeSpec names, and `@encodedName("application/json", ...)` overrides
   * the casing for one property.
   */
  "property-casing"?: PropertyCasing;
}

const STAGING = ".json-schema";

type Json = Record<string, any>;

/**
 * Wraps `@typespec/json-schema`: it owns every keyword derivable from the type graph,
 * this emitter owns everything derived from our decorators, and the two are composed
 * here rather than by a downstream build step.
 */
export async function $onEmit(
  context: EmitContext<FormSpecOptions>,
): Promise<void> {
  const program = context.program;
  if (program.compilerOptions.noEmit) return;

  const outDir = context.emitterOutputDir;
  const stagingDir = resolvePath(outDir, STAGING);

  // 1. Let the stock emitter produce the base schemas into a staging directory.
  await emitJsonSchema({
    ...context,
    emitterOutputDir: stagingDir,
    options: { "file-type": "json" },
  } as any);

  // 2. Read them back and index by $id and by file name.
  const byId = new Map<string, Json>();
  const byFile = new Map<string, Json>();
  for (const name of await listJson(program, stagingDir)) {
    const raw = await program.host.readFile(resolvePath(stagingDir, name));
    const doc = JSON.parse(raw.text) as Json;
    byFile.set(name, doc);
    if (doc.$id) byId.set(doc.$id, doc);
  }
  // The staged schemas are an intermediate in TypeSpec names, not an artifact, so they must
  // not be left beside the published ones.
  await program.host.rm(stagingDir, { recursive: true });

  const baseUri = context.options?.["base-uri"];
  const write = (rel: string, value: unknown) =>
    emitFile(program, {
      path: resolvePath(outDir, rel),
      content: JSON.stringify(value, null, 2) + "\n",
    });

  const casing = new Casing(
    program,
    context.options?.["property-casing"] ?? "preserve",
  );

  const blocks = allBlocks(program);
  const { forms } = resolveForms(program);
  const modelsByName = indexModels(program.getGlobalNamespaceType());
  // A local model with a staged schema of its own is inlined into `$defs` with its overlay
  // (see `resolveRefs`), so the overlays of models that use it don't repeat it.
  const ownsDefinition = (model: Model) =>
    modelsByName.get(model.name) === model && byFile.has(`${model.name}.json`);
  const refToDir = new Map(
    blocks.map((b) => [
      blockSchemaRef(b.id),
      b.kind === "question" ? `question-bank/${b.id}` : `forms/${b.id}`,
    ]),
  );

  for (const block of blocks) {
    // A form that cannot be published, such as one with two layouts, writes nothing.
    const form = forms.find((f) => f.model === block.model);
    if (block.kind === "form" && !form) continue;
    const dir = refToDir.get(blockSchemaRef(block.id))!;
    const stock = byId.get(resolvedSchemaId(program, block));
    if (!stock) {
      reportDiagnostic(program, {
        code: "block-not-emitted",
        target: block.model,
        format: {
          name: block.model.name || block.id,
          id: resolvedSchemaId(program, block),
          available: [...byId.keys()].sort().join(", ") || "none",
        },
      });
      continue;
    }

    // 3. Inline refs to unpublished declarations into $defs, as the goldens do.
    const defs: Json = {};
    let schema = resolveRefs(stock, {
      byFile,
      refToDir,
      defs,
      baseUri,
      from: dir,
      program,
      modelsByName,
      ownsDefinition,
    });
    // Merge the stock emitter's `$defs`, such as a scalar from a namespace without
    // `@jsonSchema`, with the inlined ones.
    if (Object.keys(defs).length)
      schema = { ...schema, $defs: { ...schema.$defs, ...defs } };

    // 4. Fold in the conditional requiredness only we can know about.
    const overlay = emitSchemaOverlay(program, block, ownsDefinition);
    if (overlay) schema = mergeSchema(schema, overlay);

    const index = emitBlockIndex(program, block);
    if (Array.isArray(index.fieldOccurrences))
      index.fieldOccurrences = index.fieldOccurrences
        .map((entry) => ({ ...entry, path: casing.pointer(entry.path) }))
        .sort((a, b) => a.path.localeCompare(b.path));

    if (block.kind === "question") {
      await write(`${dir}/schema.json`, casing.json(schema));
      await write(
        `${dir}/ui.json`,
        casing.json(
          inheritEnablement(
            wrapVisibility(dropReadOnlyEnablement(emitBlockUi(program, block))),
          ),
        ),
      );
      await write(`${dir}/index.json`, index);
      continue;
    }

    // A form's title is its own, in its manifest; its schema carries none.
    const { title: _title, ...formSchema } = schema;
    await write(`${dir}/schema.json`, casing.json(formSchema));
    await write(`${dir}/ui.json`, casing.json(formUi(program, form!)));
    await write(`${dir}/index.json`, index);
    await write(`${dir}/manifest.json`, {
      contract: "resolved-form-package/v1",
      form: form!.meta,
      artifacts: {
        "schema.json": "generated",
        "ui.json": "generated",
        "index.json": "generated",
      },
    });
  }
}

/** A form's UI: its layout's, or its own fields' presentation. */
function formUi(program: Program, form: PublishedForm) {
  return form.layout
    ? emitLayoutUi(program, resolveLayout(program, form.layout, form.model)).ui
    : inheritEnablement(
        wrapVisibility(
          dropReadOnlyEnablement(emitBlockUi(program, form.block)),
        ),
      );
}

/**
 * The `$id` the stock emitter actually wrote for a block.
 *
 * We hand it a relative id via `publishAs`, but it resolves that against the nearest
 * enclosing `@jsonSchema("<base>")` before writing the file -- see `#getDeclId` and
 * `idWithBaseURI` in `@typespec/json-schema`'s json-schema-emitter. Indexing the staged
 * output by `$id` therefore only matches if we resolve the id the same way, so this
 * mirrors that composition using the two accessors that library exports.
 */
function resolvedSchemaId(program: Program, block: Block): string {
  const relative = getId(program, block.model) ?? blockSchemaRef(block.id);
  const baseUri = findBaseUri(program, block.model);
  return baseUri ? new URL(relative, baseUri).href : relative;
}

async function listJson(program: any, dir: string): Promise<string[]> {
  try {
    const entries = await program.host.readDir(dir);
    return entries.filter((e: string) => e.endsWith(".json"));
  } catch {
    return [];
  }
}

interface RefCtx {
  byFile: Map<string, Json>;
  refToDir: Map<string, string>;
  defs: Json;
  baseUri?: string;
  from: string;
  program: EmitContext<FormSpecOptions>["program"];
  modelsByName: Map<string, Model>;
  ownsDefinition: OwnsDefinition;
}

/** Rewrite every `$ref`: published blocks keep their identity, others become `$defs`. */
function resolveRefs(node: any, ctx: RefCtx, seen = new Set<string>()): any {
  if (Array.isArray(node)) return node.map((n) => resolveRefs(n, ctx, seen));
  if (!node || typeof node !== "object") return node;

  const out: Json = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "$ref" && typeof v === "string" && !v.startsWith("#")) {
      if (ctx.refToDir.has(v)) {
        out[k] = ctx.baseUri
          ? `${ctx.baseUri.replace(/\/$/, "")}/${v}`
          : relativeRef(ctx.from, v, ctx);
        continue;
      }
      const target = ctx.byFile.get(v);
      if (!target) {
        out[k] = v;
        continue;
      }
      const name = v
        .replace(/\.json$/, "")
        .split("/")
        .pop()!;
      if (!seen.has(name)) {
        seen.add(name);
        const { $schema, $id, ...body } = target;
        const overlay = ctx.modelsByName.has(name)
          ? emitModelOverlay(
              ctx.program,
              ctx.modelsByName.get(name)!,
              ctx.ownsDefinition,
            )
          : undefined;
        ctx.defs[name] = resolveRefs(
          overlay ? mergeSchema(body, overlay) : body,
          ctx,
          seen,
        );
      }
      out[k] = `#/$defs/${name}`;
      continue;
    }
    if (k === "$id" && typeof v === "string" && ctx.baseUri) {
      out[k] = `${ctx.baseUri.replace(/\/$/, "")}/${v}`;
      continue;
    }
    out[k] = resolveRefs(v, ctx, seen);
  }
  return out;
}

function indexModels(root: Namespace): Map<string, Model> {
  const indexed = new Map<string, Model>();
  const duplicates = new Set<string>();
  const visit = (namespace: Namespace): void => {
    for (const model of namespace.models.values()) {
      if (indexed.has(model.name)) duplicates.add(model.name);
      else indexed.set(model.name, model);
    }
    for (const child of namespace.namespaces.values()) visit(child);
  };
  visit(root);
  for (const name of duplicates) indexed.delete(name);
  return indexed;
}

/** A path from one block's directory to another's schema, for base-less artifacts. */
function relativeRef(fromDir: string, ref: string, ctx: RefCtx): string {
  const toDir = ctx.refToDir.get(ref)!;
  const up = fromDir
    .split("/")
    .map(() => "..")
    .join("/");
  return `${up}/${toDir}/schema.json`;
}

/**
 * Fold the overlay over the stock schema.
 *
 * `allOf` appends, because both sides contribute branches. `properties` merges one level
 * down, because the overlay patches individual properties and replacing the map wholesale
 * would delete every property it did not mention. Anything else the overlay states, it
 * states outright.
 */
function mergeSchema(a: Json, b: Json): Json {
  const out = { ...a };
  for (const [key, value] of Object.entries(b)) {
    if (key === "allOf" && Array.isArray(out.allOf)) {
      out.allOf = [...out.allOf, ...value];
    } else if (key === "required" && Array.isArray(out.required)) {
      // Requiredness only adds: a model-level @Validation.required keeps what the model
      // already requires.
      out.required = [...new Set([...out.required, ...value])];
    } else if (
      key === "properties" &&
      isObject(out.properties) &&
      isObject(value)
    ) {
      out.properties = { ...out.properties };
      for (const [name, patch] of Object.entries(value as Json)) {
        const existing = out.properties[name];
        out.properties[name] = isObject(existing)
          ? mergeSchema(existing as Json, patch as Json)
          : patch;
      }
    } else if (isObject(out[key]) && isObject(value)) {
      out[key] = mergeSchema(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
