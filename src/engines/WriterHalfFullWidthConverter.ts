export interface WidthConvertOptions {
  convertPunctuation?: boolean;
  convertAlphanumeric?: boolean;
  preserveUrlsAndEmails?: boolean;
}

export class WriterHalfFullWidthConverter {
  private static readonly HALF_TO_FULL_PUNCT: Record<string, string> = {
    ",": "，",
    ".": "。",
    "!": "！",
    "?": "？",
    ":": "：",
    ";": "；",
    "(": "（",
    ")": "）",
    "[": "【",
    "]": "】",
    "<": "《",
    ">": "》"
  };

  private static readonly FULL_TO_HALF_PUNCT: Record<string, string> = Object.fromEntries(
    Object.entries(WriterHalfFullWidthConverter.HALF_TO_FULL_PUNCT).map(([k, v]) => [v, k])
  );

  public static toFullWidth(text: string, options?: WidthConvertOptions): string {
    const opts: WidthConvertOptions = {
      convertPunctuation: true,
      convertAlphanumeric: false,
      preserveUrlsAndEmails: true,
      ...options
    };

    return this.processProtected(text, opts.preserveUrlsAndEmails ?? true, (segment) => {
      let res = "";
      for (const ch of segment) {
        if (opts.convertPunctuation && this.HALF_TO_FULL_PUNCT[ch]) {
          res += this.HALF_TO_FULL_PUNCT[ch];
        } else if (opts.convertAlphanumeric && ch >= "0" && ch <= "9") {
          res += String.fromCharCode(ch.charCodeAt(0) + 0xfee0);
        } else if (opts.convertAlphanumeric && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z"))) {
          res += String.fromCharCode(ch.charCodeAt(0) + 0xfee0);
        } else {
          res += ch;
        }
      }
      return res;
    });
  }

  public static toHalfWidth(text: string, options?: WidthConvertOptions): string {
    const opts: WidthConvertOptions = {
      convertPunctuation: true,
      convertAlphanumeric: false,
      preserveUrlsAndEmails: true,
      ...options
    };

    return this.processProtected(text, opts.preserveUrlsAndEmails ?? true, (segment) => {
      let res = "";
      for (const ch of segment) {
        if (opts.convertPunctuation && this.FULL_TO_HALF_PUNCT[ch]) {
          res += this.FULL_TO_HALF_PUNCT[ch];
        } else {
          const code = ch.charCodeAt(0);
          if (opts.convertAlphanumeric && code >= 0xff10 && code <= 0xff19) {
            res += String.fromCharCode(code - 0xfee0);
          } else if (opts.convertAlphanumeric && ((code >= 0xff21 && code <= 0xff3a) || (code >= 0xff41 && code <= 0xff5a))) {
            res += String.fromCharCode(code - 0xfee0);
          } else {
            res += ch;
          }
        }
      }
      return res;
    });
  }

  private static processProtected(
    text: string,
    protect: boolean,
    transform: (s: string) => string
  ): string {
    if (!protect) return transform(text);
    const regex = /(https?:\/\/[a-zA-Z0-9_.~:/?#@!$&'*,+=%-]+|[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+)/g;
    const parts: string[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        parts.push(transform(text.substring(lastIndex, match.index)));
      }
      parts.push(match[0]);
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < text.length) {
      parts.push(transform(text.substring(lastIndex)));
    }
    return parts.join("");
  }
}
