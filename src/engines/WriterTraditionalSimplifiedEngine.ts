/**
 * 中文简繁体与海峡两岸词汇双向智能转译引擎（35.1）
 * 支持字级简繁映射与政务/IT 行业术语两岸词汇（大陆↔港澳台）双向转译
 */

export type ChineseScriptVariant = "zh-CN" | "zh-TW";

export interface IScriptConversionOptions {
  targetVariant: ChineseScriptVariant;
  convertRegionalTerms?: boolean;
}

export interface IScriptConversionResult {
  convertedText: string;
  termReplacements: number;
  charReplacements: number;
}

const REGIONAL_TERMS_CN_TO_TW: ReadonlyArray<readonly [string, string]> = [
  ["计算机", "電腦"],
  ["软件", "軟體"],
  ["硬件", "硬體"],
  ["默认", "預設"],
  ["信息", "資訊"],
  ["数据库", "資料庫"],
  ["服务器", "伺服器"],
  ["网络", "網路"],
  ["内存", "記憶體"],
  ["硬盘", "硬碟"],
  ["打印", "列印"],
  ["项目", "專案"],
  ["视频", "影片"],
  ["音频", "音訊"],
  ["文件", "檔案"],
  ["程序", "程式"],
  ["优化", "最佳化"],
  ["登录", "登入"],
  ["激活", "啟用"],
  ["互联网", "網際網路"]
];

const CHAR_PAIRS_CN_TO_TW: ReadonlyArray<readonly [string, string]> = [
  ["国", "國"], ["发", "發"], ["电", "電"], ["书", "書"], ["学", "學"],
  ["会", "會"], ["对", "對"], ["为", "為"], ["这", "這"], ["个", "個"],
  ["时", "時"], ["来", "來"], ["经", "經"], ["过", "過"], ["机", "機"],
  ["关", "關"], ["开", "開"], ["点", "點"], ["动", "動"], ["实", "實"],
  ["现", "現"], ["体", "體"], ["业", "業"], ["务", "務"], ["报", "報"],
  ["表", "表"], ["格", "格"], ["数", "數"], ["据", "據"], ["总", "總"],
  ["结", "結"], ["构", "構"], ["标", "標"], ["准", "準"], ["规", "規"],
  ["范", "範"], ["审", "審"], ["核", "核"], ["批", "批"], ["注", "註"],
  ["签", "簽"], ["章", "章"], ["印", "印"], ["档", "檔"], ["案", "案"],
  ["简", "簡"], ["繁", "繁"], ["转", "轉"], ["换", "換"], ["译", "譯"],
  ["语", "語"], ["言", "言"], ["词", "詞"], ["汇", "彙"], ["处", "處"],
  ["理", "理"], ["设", "設"], ["置", "置"], ["编", "編"], ["辑", "輯"],
  ["页", "頁"], ["边", "邊"], ["距", "距"], ["纵", "縱"], ["横", "橫"],
  ["向", "向"], ["图", "圖"], ["画", "畫"], ["线", "線"], ["条", "條"],
  ["码", "碼"], ["权", "權"], ["限", "限"], ["护", "護"], ["密", "密"],
  ["区", "區"], ["域", "域"], ["链", "鏈"], ["接", "接"], ["统", "統"],
  ["计", "計"], ["算", "算"], ["录", "錄"], ["入", "入"], ["输", "輸"],
  ["导", "導"], ["览", "覽"], ["视", "視"], ["窗", "窗"], ["栏", "欄"]
];

function buildCharMap(toTraditional: boolean): Map<string, string> {
  const mapping = new Map<string, string>();
  for (const [simplified, traditional] of CHAR_PAIRS_CN_TO_TW) {
    if (simplified === traditional) continue;
    if (toTraditional) {
      mapping.set(simplified, traditional);
    } else {
      mapping.set(traditional, simplified);
    }
  }
  return mapping;
}

const MAP_CN_TO_TW = buildCharMap(true);
const MAP_TW_TO_CN = buildCharMap(false);

export class WriterTraditionalSimplifiedEngine {
  public static convert(
    inputText: string,
    options: IScriptConversionOptions
  ): IScriptConversionResult {
    const toTraditional = options.targetVariant === "zh-TW";
    const enableTerms = options.convertRegionalTerms !== false;
    let working = inputText;
    let termReplacements = 0;

    if (enableTerms) {
      const termOutcome = this.applyTermDictionary(working, toTraditional);
      working = termOutcome.text;
      termReplacements = termOutcome.count;
    }

    const charOutcome = this.applyCharMapping(working, toTraditional);
    return {
      convertedText: charOutcome.text,
      termReplacements,
      charReplacements: charOutcome.count
    };
  }

  private static applyTermDictionary(
    text: string,
    toTraditional: boolean
  ): { text: string; count: number } {
    let result = text;
    let count = 0;
    const sortedTerms = [...REGIONAL_TERMS_CN_TO_TW].sort((first, second) => {
      const lenA = toTraditional ? first[0].length : first[1].length;
      const lenB = toTraditional ? second[0].length : second[1].length;
      return lenB - lenA;
    });

    for (const [cnTerm, twTerm] of sortedTerms) {
      const source = toTraditional ? cnTerm : twTerm;
      const target = toTraditional ? twTerm : cnTerm;
      if (!result.includes(source)) continue;
      const segments = result.split(source);
      count += segments.length - 1;
      result = segments.join(target);
    }
    return { text: result, count };
  }

  private static applyCharMapping(
    text: string,
    toTraditional: boolean
  ): { text: string; count: number } {
    const charMap = toTraditional ? MAP_CN_TO_TW : MAP_TW_TO_CN;
    const outputChars: string[] = [];
    let count = 0;

    for (const char of text) {
      const mapped = charMap.get(char);
      if (mapped) {
        outputChars.push(mapped);
        count += 1;
      } else {
        outputChars.push(char);
      }
    }
    return { text: outputChars.join(""), count };
  }
}
