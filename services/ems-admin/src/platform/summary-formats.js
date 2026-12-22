// 盤查總表的「各院習慣格式」：頁籤名稱要跟該院原檔工作表名稱一字不差（下載原檔格式、邀請確認都靠名稱對應）。
// 每院一份頁籤清單；每個標的歸到第一個符合的頁籤，都不符合的落到環境部盤查表單頁籤（TABS）兜底，
// 一個標的都沒有的頁籤不出現（不印空白頁）。新院所沒有設定時整本照環境部表單頁籤。
//
// 規則欄位：items＝盤點項目代碼；tab＝環境部表單頁籤（tabOf）；re＝標的名稱；fuel＝gasoline／diesel；
//           deduct＝盤查扣除（attrs.ghgDeduct）；not＝名稱排除
//           derived＝由其他頁算出來的頁（列出同一批標的，資料一變就要重新確認）；info＝說明頁（沒有數據，不用確認）
//           這兩種只存在於院方原檔，平台統一格式不另外產生
import { j } from './util.js';

const fuelOf = (a) => {
  const attrs = typeof a.attrs === 'string' ? j(a.attrs, {}) : a.attrs || {};
  if (attrs.fuel === 'gasoline' || /汽油/.test(a.name)) return 'gasoline';
  if (attrs.fuel === 'diesel' || /柴油/.test(a.name)) return 'diesel';
  return attrs.fuel || null;
};

export function matches(rule, a, tabOf) {
  const attrs = typeof a.attrs === 'string' ? j(a.attrs, {}) : a.attrs || {};
  if (rule.items && !rule.items.includes(a.item_code)) return false;
  if (rule.tab && tabOf(a) !== rule.tab) return false;
  if (rule.re && !rule.re.test(a.name)) return false;
  if (rule.not && rule.not.test(a.name)) return false;
  if (rule.fuel && fuelOf(a) !== rule.fuel) return false;
  if (rule.deduct !== undefined && !!attrs.ghgDeduct !== rule.deduct) return false;
  return true;
}

const UREA = /尿素/;
const REF = (name, re) => ({ name, items: ['GAS-REF'], re });
const CAR_AC = /公務車|車輛/;

// 802、814 是同一位顧問的工作簿格式（編號頁籤）；803 是 2026 年顧問盤查表（類別頁籤）；818 是活動數據收集表＋盤查清冊
export const FORMATS = {
  802: { label: '國軍高雄總醫院溫室氣體盤查工作簿', sheets: [
    { name: '1. 廚房_天然氣', items: ['GAS-NG'] },
    { name: '2. 廚房_液化石油氣', items: ['GAS-LPG'] },
    { name: '3. 緊急發電機', items: ['OIL-GEN'] },
    { name: '5. 公務車_汽油', items: ['OIL-VEH'], fuel: 'gasoline' },
    { name: '6. 公務車_柴油', items: ['OIL-VEH'], fuel: 'diesel' },
    { name: '27_車用尿素', re: UREA },
    REF('18. 公務車空調', CAR_AC),
    REF('13. 飲水機(具冰水功能)', /飲水機/),
    REF('14. 除濕機', /除濕機/),
    REF('15. 雜項冷藏設備', /雜項/),
    REF('16. 醫用冷藏冷凍設備', /醫用冷藏/),
    REF('17. 製冰機', /製冰機/),
    { name: '12. 空調設備－冷氣空調、冰水主機', items: ['GAS-REF'] },
    { name: '19. 麻醉科各式麻醉藥品（氟烷氣體）使用量', re: /麻醉/ },
    { name: '21. 混合氣體鋼瓶', items: ['GAS-MED'], re: /混合/ },
    { name: '20. CO2氣體鋼瓶', items: ['GAS-MED'], re: /CO₂|CO2|二氧化碳/ },
    { name: '22. CO2滅火器', items: ['GAS-FIRE'] },
    { name: '28. WD-40噴灌', re: /WD-?40/ },
    { name: '25. 電力使用量(new)', items: ['ELE-GRID'] },
    { name: '26-2. 外部單位電力使用量 (營站)', deduct: true, re: /營站/ },
    { name: '26-1. 外部單位電力使用量(委外單位）', deduct: true, tab: 'electricity' },
  ] },
  // 804 是第三方查證後的盤查清冊：所有活動數據都在「3. 逐筆」一頁，其餘各頁由它算出
  804: { label: '國軍桃園總醫院溫室氣體盤查清冊', sheets: [
    { name: '目錄', info: true },
    { name: '排放源分類說明', info: true },
    { name: '1.1. 基本資料', info: true },
    { name: '1.2. 組織邊界', info: true },
    { name: '2. 排放源鑑別暨係數管理表', derived: true },
    { name: '3. 逐筆溫室氣體排放量', items: ['GAS-NG', 'GAS-LPG', 'OIL-GEN', 'OIL-VEH', 'OIL-LUBE', 'GAS-REF', 'GAS-MED', 'GAS-FIRE', 'ELE-GRID'] },
    { name: '4. 溫室氣體排放量', derived: true },
    { name: '5.1. 彙整報表', derived: true },
    { name: '5.2. 系統簡易彙整表', derived: true },
    { name: '(1) 數據品質管理', derived: true },
    { name: '(2) 量化不確定性', derived: true, items: ['ELE-GRID'] },
  ] },
  803: { label: '國軍臺中總醫院溫室氣體盤查表', sheets: [
    { name: '類別1(固定燃燒)', tab: 'stationary' },
    { name: '類別1(移動燃燒)', tab: 'mobile' },
    { name: '類別1(製程排放)', tab: 'process' },
    { name: '類別1(逸散-冷煤)', tab: 'refrigerant' },
    { name: '類別1(逸散-化糞池調查表)', tab: 'septic' },
    { name: '類別1(滅火器調查表)', tab: 'other' },
    { name: '類別2(用電量)', tab: 'electricity' },
    { name: '類別4自來水', tab: 'water' },
    { name: '類別4固體及液體廢棄物運送+ 處理', items: ['ACT-WASTE'] },
  ] },
  814: { label: '岡山分院溫室氣體盤查工作簿', sheets: [
    { name: '1. 廚房-瓦斯爐', items: ['GAS-NG', 'GAS-LPG'] },
    { name: '2. 緊急發電機', items: ['OIL-GEN'] },
    { name: '2. 公務車_汽油', items: ['OIL-VEH'], fuel: 'gasoline' },
    { name: '3. 公務車_柴油', items: ['OIL-VEH'], fuel: 'diesel' },
    { name: '4. 車用尿素(無)', re: UREA },
    { name: '5-2. 化糞池-常駐人員工時統計', items: ['ACT-STAFF'], re: /常駐/ },
    { name: '5-5. 化糞池-住宿人數統計', items: ['ACT-STAFF'], re: /宿舍|住宿/ },
    { name: '5-4. 化糞池-住院人日統計', items: ['ACT-PATIENT'] },
    { name: '5-3. 化糞池-就醫人次統計', items: ['ACT-STAFF'], re: /就醫|門急診|就診/ },
    { name: '5-1. 化糞池-員工工時統計', items: ['ACT-STAFF'] },
    { name: '7-1. 氣喘藥品 ', re: /氣喘/ },
    REF('6-7. 冷媒填充-公務車空調', CAR_AC),
    REF('6-2. 冷媒填充-飲水機', /飲水機/),
    REF('6-3. 冷媒填充-除濕機', /除濕機/),
    REF('6-4. 冷媒填充-雜項冷藏設備', /雜項/),
    REF('6-5. 冷媒填充-醫用冷藏冷凍設備', /醫用冷藏/),
    REF('6-6. 冷媒填充-製冰機', /製冰機/),
    { name: '6-1. 冷媒填充-空調設備、冰水主機', items: ['GAS-REF'] },
    { name: '7. 麻醉科各式麻醉藥品使用量', re: /麻醉/ },
    { name: '9. 混合氣體鋼瓶（1500L、6000L）', items: ['GAS-MED'], re: /混合/ },
    { name: '8. CO2氣體鋼瓶（3.4L、40L）', items: ['GAS-MED'], re: /CO₂|CO2|二氧化碳/ },
    { name: '10. CO2滅火器', items: ['GAS-FIRE'], re: /CO₂|CO2|二氧化碳/ },
    { name: '11. 環保氣體滅火器', items: ['GAS-FIRE'] },
    { name: '12-1. 電力使用', items: ['ELE-GRID'] },
    { name: '12-2. 外部單位電力使用', deduct: true, tab: 'electricity' },
  ] },
  818: { label: '北投分院活動數據收集表＋盤查清冊', sheets: [
    { name: '用電量', tab: 'electricity' },
    { name: '公務車汽柴油', items: ['OIL-VEH'] },
    { name: '公務車汽柴油', re: UREA },
    { name: '柴油(緊急發電機)', items: ['OIL-GEN'] },
    { name: '廚房瓦斯', items: ['GAS-NG', 'GAS-LPG'] },
    { name: '冷媒', items: ['GAS-REF'] },
    { name: '滅火器', items: ['GAS-FIRE'] },
    { name: '醫用氣體', items: ['GAS-MED'] },
    { name: '水肥-人時彙整表', tab: 'septic' },
    { name: '用水量', tab: 'water' },
    { name: '廢棄物', items: ['ACT-WASTE'] },
  ] },
};
