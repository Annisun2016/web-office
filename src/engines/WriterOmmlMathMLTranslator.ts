export class WriterOmmlMathMLTranslator {
  private static transformMathMlInner(mathMlText: string): string {
    let clean = mathMlText.trim().replace(/<\/?math[^>]*>/gi, "");

    // 转译 mfrac -> m:f
    clean = clean.replace(/<mfrac>([\s\S]*?)<\/mfrac>/gi, (_m, inner) => {
      const tags = inner.match(/<(\w+)[^>]*>[\s\S]*?<\/\1>/gi) || [];
      const num = tags[0] ? WriterOmmlMathMLTranslator.transformMathMlInner(tags[0]) : "";
      const den = tags[1] ? WriterOmmlMathMLTranslator.transformMathMlInner(tags[1]) : "";
      return `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
    });

    // 转译 msup -> m:sSup
    clean = clean.replace(/<msup>([\s\S]*?)<\/msup>/gi, (_m, inner) => {
      const tags = inner.match(/<(\w+)[^>]*>[\s\S]*?<\/\1>/gi) || [];
      const base = tags[0] ? WriterOmmlMathMLTranslator.transformMathMlInner(tags[0]) : "";
      const sup = tags[1] ? WriterOmmlMathMLTranslator.transformMathMlInner(tags[1]) : "";
      return `<m:sSup><m:e>${base}</m:e><m:sup>${sup}</m:sup></m:sSup>`;
    });

    // 转译 msub -> m:sSub
    clean = clean.replace(/<msub>([\s\S]*?)<\/msub>/gi, (_m, inner) => {
      const tags = inner.match(/<(\w+)[^>]*>[\s\S]*?<\/\1>/gi) || [];
      const base = tags[0] ? WriterOmmlMathMLTranslator.transformMathMlInner(tags[0]) : "";
      const sub = tags[1] ? WriterOmmlMathMLTranslator.transformMathMlInner(tags[1]) : "";
      return `<m:sSub><m:e>${base}</m:e><m:sub>${sub}</m:sub></m:sSub>`;
    });

    // 转译 msqrt -> m:rad
    clean = clean.replace(/<msqrt>([\s\S]*?)<\/msqrt>/gi, (_m, inner) => {
      const base = WriterOmmlMathMLTranslator.transformMathMlInner(inner);
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${base}</m:e></m:rad>`;
    });

    // 转译 mfenced -> m:d
    clean = clean.replace(/<mfenced(?:\s+open="([^"]*)")?(?:\s+close="([^"]*)")?>([\s\S]*?)<\/mfenced>/gi, (_m, open = "(", close = ")", inner) => {
      const base = WriterOmmlMathMLTranslator.transformMathMlInner(inner);
      return `<m:d><m:dPr><m:begChr m:val="${open}"/><m:endChr m:val="${close}"/></m:dPr><m:e>${base}</m:e></m:d>`;
    });

    // 转译 mi, mn, mo -> m:r
    clean = clean.replace(/<(?:mi|mn|mo)[^>]*>(.*?)<\/(?:mi|mn|mo)>/gi, (_m, text) => {
      return `<m:r><m:t>${text}</m:t></m:r>`;
    });

    return clean;
  }

  public static mathMlToOmml(mathMl: string): string {
    const inner = WriterOmmlMathMLTranslator.transformMathMlInner(mathMl);
    return `<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${inner}</m:oMath>`;
  }

  private static transformOmmlInner(ommlText: string): string {
    let clean = ommlText.trim().replace(/<\/?m:oMath[^>]*>/gi, "");

    // m:f -> mfrac
    clean = clean.replace(/<m:f>[\s\S]*?<m:num>([\s\S]*?)<\/m:num>[\s\S]*?<m:den>([\s\S]*?)<\/m:den>[\s\S]*?<\/m:f>/gi, (_m, num, den) => {
      return `<mfrac>${WriterOmmlMathMLTranslator.transformOmmlInner(num)}${WriterOmmlMathMLTranslator.transformOmmlInner(den)}</mfrac>`;
    });

    // m:sSup -> msup
    clean = clean.replace(/<m:sSup>[\s\S]*?<m:e>([\s\S]*?)<\/m:e>[\s\S]*?<m:sup>([\s\S]*?)<\/m:sup>[\s\S]*?<\/m:sSup>/gi, (_m, base, sup) => {
      return `<msup>${WriterOmmlMathMLTranslator.transformOmmlInner(base)}${WriterOmmlMathMLTranslator.transformOmmlInner(sup)}</msup>`;
    });

    // m:sSub -> msub
    clean = clean.replace(/<m:sSub>[\s\S]*?<m:e>([\s\S]*?)<\/m:e>[\s\S]*?<m:sub>([\s\S]*?)<\/m:sub>[\s\S]*?<\/m:sSub>/gi, (_m, base, sub) => {
      return `<msub>${WriterOmmlMathMLTranslator.transformOmmlInner(base)}${WriterOmmlMathMLTranslator.transformOmmlInner(sub)}</msub>`;
    });

    // m:rad -> msqrt
    clean = clean.replace(/<m:rad>[\s\S]*?<m:e>([\s\S]*?)<\/m:e>[\s\S]*?<\/m:rad>/gi, (_m, inner) => {
      return `<msqrt>${WriterOmmlMathMLTranslator.transformOmmlInner(inner)}</msqrt>`;
    });

    // m:d -> mfenced
    clean = clean.replace(/<m:d>[\s\S]*?<m:dPr>.*?<m:begChr m:val="([^"]*)".*?<m:endChr m:val="([^"]*)".*?<\/m:dPr>[\s\S]*?<m:e>([\s\S]*?)<\/m:e>[\s\S]*?<\/m:d>/gi, (_m, open, close, inner) => {
      return `<mfenced open="${open}" close="${close}">${WriterOmmlMathMLTranslator.transformOmmlInner(inner)}</mfenced>`;
    });

    // m:r -> mi/mn/mo
    clean = clean.replace(/<m:r>[\s\S]*?<m:t>([\s\S]*?)<\/m:t>[\s\S]*?<\/m:r>/gi, (_m, text) => {
      const isNum = /^\d+$/.test(text);
      const isOp = /^[+\-×÷=<>]$/.test(text);
      if (isNum) return `<mn>${text}</mn>`;
      if (isOp) return `<mo>${text}</mo>`;
      return `<mi>${text}</mi>`;
    });

    return clean;
  }

  public static ommlToMathMl(omml: string): string {
    const inner = WriterOmmlMathMLTranslator.transformOmmlInner(omml);
    return `<math xmlns="http://www.w3.org/1998/Math/MathML">${inner}</math>`;
  }
}
