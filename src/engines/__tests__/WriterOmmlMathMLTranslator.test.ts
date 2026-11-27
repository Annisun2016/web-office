import { describe, it, expect } from "vitest";
import {
  WriterOmmlMathMLTranslator
} from "../WriterOmmlMathMLTranslator";

describe("WriterOmmlMathMLTranslator - MathML 与 DOCX 原生 OMML 双向转译", () => {
  it("分数（mfrac <-> m:f）双向高保真转译", () => {
    const mathMl = "<math><mfrac><mi>a</mi><mi>b</mi></mfrac></math>";
    const omml = WriterOmmlMathMLTranslator.mathMlToOmml(mathMl);

    expect(omml).toContain("<m:oMath");
    expect(omml).toContain("<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>");

    const roundtrip = WriterOmmlMathMLTranslator.ommlToMathMl(omml);
    expect(roundtrip).toContain("<mfrac><mi>a</mi><mi>b</mi></mfrac>");
  });

  it("上标与下标（msup/msub <-> m:sSup/m:sSub）转译", () => {
    const mathMl = "<math><msup><mi>x</mi><mn>2</mn></msup></math>";
    const omml = WriterOmmlMathMLTranslator.mathMlToOmml(mathMl);

    expect(omml).toContain("<m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>");

    const roundtrip = WriterOmmlMathMLTranslator.ommlToMathMl(omml);
    expect(roundtrip).toContain("<msup><mi>x</mi><mn>2</mn></msup>");
  });

  it("平方根与括号包裹（msqrt/mfenced <-> m:rad/m:d）转译", () => {
    const mathMl = "<math><msqrt><mi>x</mi></msqrt></math>";
    const omml = WriterOmmlMathMLTranslator.mathMlToOmml(mathMl);

    expect(omml).toContain("<m:rad>");
    expect(omml).toContain("<m:t>x</m:t>");

    const fended = "<math><mfenced open=\"[\" close=\"]\"><mi>y</mi></mfenced></math>";
    const fendedOmml = WriterOmmlMathMLTranslator.mathMlToOmml(fended);
    expect(fendedOmml).toContain("<m:begChr m:val=\"[\"/>");
    expect(fendedOmml).toContain("<m:endChr m:val=\"]\"/>");
  });
});
