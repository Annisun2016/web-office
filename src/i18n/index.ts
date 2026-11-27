/**
 * 国际化（i18n）全量注册入口：
 * 基于 src/i18n/core 同步注册办公套件全部命名空间（ribbon / writer / et / wpp / pdf / ai / macro），
 * 100% 保持现有办公引擎与单测的同步调用约定。
 */

import zhRibbon from "./locales/zh-CN/ribbon.json";
import zhWriter from "./locales/zh-CN/writer.json";
import zhAi from "./locales/zh-CN/ai.json";
import zhEt from "./locales/zh-CN/et.json";
import zhWpp from "./locales/zh-CN/wpp.json";
import zhPdf from "./locales/zh-CN/pdf.json";
import zhMacro from "./locales/zh-CN/macro.json";

import enRibbon from "./locales/en-US/ribbon.json";
import enWriter from "./locales/en-US/writer.json";
import enAi from "./locales/en-US/ai.json";
import enEt from "./locales/en-US/et.json";
import enWpp from "./locales/en-US/wpp.json";
import enPdf from "./locales/en-US/pdf.json";
import enMacro from "./locales/en-US/macro.json";

import {
  registerLocaleNamespace,
  registerRibbonCatalog,
  type MessageNode,
  type RibbonDictionary
} from "./core";

registerRibbonCatalog(zhRibbon as RibbonDictionary, enRibbon as RibbonDictionary);
registerLocaleNamespace("writer", zhWriter as MessageNode, enWriter as MessageNode);
registerLocaleNamespace("ai", zhAi as MessageNode, enAi as MessageNode);
registerLocaleNamespace("et", zhEt as MessageNode, enEt as MessageNode);
registerLocaleNamespace("wpp", zhWpp as MessageNode, enWpp as MessageNode);
registerLocaleNamespace("pdf", zhPdf as MessageNode, enPdf as MessageNode);
registerLocaleNamespace("macro", zhMacro as MessageNode, enMacro as MessageNode);

export * from "./core";
