import type { Decorator } from "@typespec/compiler";
import { type DocParamTagNode, SyntaxKind } from "@typespec/compiler/ast";
import { describe, expect, it } from "vitest";
import { Tester } from "./tester.js";

/** The `@param` names in the doc comment of decorator `name` in namespace `ns`. */
const paramDocs = async (ns: string, name: string) => {
  const { program } = await Tester.compile(`import "simpler-forms";`);
  const declaration: Decorator = program
    .getGlobalNamespaceType()
    .namespaces.get("SimplerForms")!
    .namespaces.get(ns)!
    .decoratorDeclarations.get(name)!;
  const documented = declaration
    .node!.docs.flatMap((doc) => doc.tags)
    .filter(
      (tag): tag is DocParamTagNode => tag.kind === SyntaxKind.DocParamTag,
    )
    .map((tag) => tag.paramName.sv);
  return { declared: declaration.parameters.map((p) => p.name), documented };
};

describe("condition decorator declarations", () => {
  it.each([
    ["Validation", "required"],
    ["Validation", "constraints"],
    ["UI", "readOnly"],
    ["UI", "visible"],
    ["UI", "enabled"],
  ])("document every parameter with @param (%s.%s)", async (ns, name) => {
    const { declared, documented } = await paramDocs(ns, name);
    expect(documented).toEqual(declared);
  });
});
