// 資料字典種子：單位、指標、盤點項目（PRD §4 四大面向＋營運活動分母＋保留參照）。
// 只在資料表為空或項目不存在時寫入；之後一律由管理後台維護（有版本）。

export const DOMAINS = {
  oil: { name: '油', icon: '🛢' },
  water: { name: '水', icon: '💧' },
  electricity: { name: '電', icon: '⚡' },
  gas: { name: '氣', icon: '🧪' },
  activity: { name: '營運活動', icon: '🏥' },
  reference: { name: '其他盤查參照', icon: '📎' },
};

// [code, 名稱, 維度, 基準單位, 換算到基準的倍率]
export const UNITS = [
  ['kWh', '度（kWh）', 'energy_e', 'kWh', 1], ['MWh', 'MWh', 'energy_e', 'kWh', 1000],
  ['kW', 'kW', 'power', 'kW', 1], ['MW', 'MW', 'power', 'kW', 1000],
  ['L', '公升', 'volume', 'L', 1], ['kL', '公秉', 'volume', 'L', 1000],
  ['m3', '立方公尺（度）', 'volume_w', 'm3', 1], ['ML', '百萬公升', 'volume_w', 'm3', 1000],
  ['Nm3', '立方公尺（氣體）', 'volume_g', 'Nm3', 1],
  ['kg', '公斤', 'mass', 'kg', 1], ['t', '公噸', 'mass', 'kg', 1000], ['g', '公克', 'mass', 'kg', 0.001],
  ['TWD', '新臺幣元', 'currency', 'TWD', 1], ['kTWD', '千元', 'currency', 'TWD', 1000],
  ['h', '小時', 'time', 'h', 1], ['km', '公里', 'distance', 'km', 1],
  ['pct', '%', 'ratio', 'pct', 1], ['RTh', '冷凍噸時', 'cooling_load', 'RTh', 1], ['count', '個／次', 'count', 'count', 1], ['cylinder', '瓶', 'count_cyl', 'cylinder', 1],
  ['person', '人', 'people', 'person', 1], ['person_h', '人時', 'people_time', 'person_h', 1], ['person_day', '人日', 'people_day', 'person_day', 1],
  ['visit', '人次', 'visits', 'visit', 1], ['bed', '床', 'beds', 'bed', 1], ['bed_day', '床日', 'bed_days', 'bed_day', 1],
  ['m2', '平方公尺', 'area', 'm2', 1], ['ping', '坪', 'area', 'm2', 3.305785],
  ['kcal', '千卡', 'heat', 'kcal', 1], ['MJ', 'MJ', 'heat', 'kcal', 238.8459], ['GJ', 'GJ', 'heat', 'kcal', 238845.9],
  ['kgCO2e', '公斤 CO₂e', 'ghg', 'kgCO2e', 1], ['tCO2e', '公噸 CO₂e', 'ghg', 'kgCO2e', 1000],
  ['toe', '公噸油當量', 'toe', 'toe', 1], ['kgoe', '公斤油當量', 'toe', 'toe', 0.001],
  ['mg_L', 'mg/L', 'concentration', 'mg_L', 1],
];

// [code, domain, 名稱, 語意, 值型態, 標準單位, 說明]
// 語意分開存：購買、領用、消耗、庫存、費用不可互相取代（PRD §4.1）；取水、排水、耗水分開（§4.2）
export const METRICS = [
  // 電
  ['elec_purchased_kwh', 'electricity', '外購電力用電量', 'usage', 'interval', 'kWh', '台電帳單計費度數（含尖離峰合計）'],
  ['elec_meter_reading_kwh', 'electricity', '電表累積讀值', 'reading', 'cumulative', 'kWh', '累積讀值，系統計算差分；換表、歸零、倍率另記'],
  ['elec_metered_kwh', 'electricity', '表計用電量', 'usage', 'interval', 'kWh', 'EMS／智慧電表／分表區間用電'],
  ['elec_cost_twd', 'electricity', '電費', 'cost', 'interval', 'TWD', '帳單應繳總額'],
  ['elec_peak_demand_kw', 'electricity', '最高需量', 'demand', 'interval', 'kW', '計費期間最高需量'],
  ['elec_contract_kw', 'electricity', '經常契約容量', 'capacity', 'stock', 'kW', ''],
  // 電費單細項（能源查核申報表五之二：時段度數、時段最高需量、轉供度數、功因）
  ['elec_peak_kwh', 'electricity', '尖峰度數', 'usage_tou', 'interval', 'kWh', '帳單時段度數；夏月／非夏月依帳單'],
  ['elec_semipeak_kwh', 'electricity', '半尖峰度數', 'usage_tou', 'interval', 'kWh', ''],
  ['elec_satsemipeak_kwh', 'electricity', '週六半尖峰度數', 'usage_tou', 'interval', 'kWh', ''],
  ['elec_offpeak_kwh', 'electricity', '離峰度數', 'usage_tou', 'interval', 'kWh', ''],
  ['elec_demand_semipeak_kw', 'electricity', '半尖峰最高需量', 'demand', 'interval', 'kW', '「最高需量」欄為尖峰時段'],
  ['elec_demand_satsemipeak_kw', 'electricity', '週六半尖峰最高需量', 'demand', 'interval', 'kW', ''],
  ['elec_demand_offpeak_kw', 'electricity', '離峰最高需量', 'demand', 'interval', 'kW', ''],
  ['elec_wheeled_kwh', 'electricity', '轉供度數', 'wheeled', 'interval', 'kWh', '購買再生能源經台電電網轉供之用電量（帳單載明）'],
  ['elec_power_factor_pct', 'electricity', '功率因數', 'power_factor', 'interval', 'pct', '帳單平均功因'],
  ['elec_contract_semipeak_kw', 'electricity', '半尖峰契約容量', 'capacity', 'stock', 'kW', ''],
  ['elec_contract_satsemipeak_kw', 'electricity', '週六半尖峰契約容量', 'capacity', 'stock', 'kW', ''],
  ['elec_contract_offpeak_kw', 'electricity', '離峰契約容量', 'capacity', 'stock', 'kW', ''],
  ['elec_generated_kwh', 'electricity', '自發電量', 'generation', 'interval', 'kWh', '太陽能等院內發電系統總發電'],
  ['elec_self_used_kwh', 'electricity', '自發自用電量', 'self_use', 'interval', 'kWh', ''],
  ['elec_exported_kwh', 'electricity', '售電／輸出電量', 'export', 'interval', 'kWh', '躉售或轉供，不可再計入自用'],
  ['elec_rec_kwh', 'electricity', '再生能源憑證電量', 'certificate', 'interval', 'kWh', '憑證認列另依條件，不因名稱為綠電自動扣減'],
  ['imported_energy_gj', 'electricity', '外購蒸汽／熱能／冷能', 'usage', 'interval', 'GJ', '供應商帳單；類別二輸入能源'],
  ['ess_charge_kwh', 'electricity', '儲能充電量', 'ess_charge', 'interval', 'kWh', '充電與放電不可互抵成組織用電'],
  ['ess_discharge_kwh', 'electricity', '儲能放電量', 'ess_discharge', 'interval', 'kWh', ''],
  ['ess_soc_pct', 'electricity', '儲能電量（SOC）', 'state', 'stock', 'pct', ''],
  ['ess_charge_total_kwh', 'electricity', '儲能累積充電讀值', 'reading', 'cumulative', 'kWh', 'PCS 累積充電量，系統差分成區間充電量'],
  ['ess_discharge_total_kwh', 'electricity', '儲能累積放電讀值', 'reading', 'cumulative', 'kWh', ''],
  ['equip_runtime_h', 'electricity', '設備運轉時數', 'runtime', 'interval', 'h', ''],
  ['equip_rated_kw', 'electricity', '設備額定功率', 'capacity', 'stock', 'kW', '設備特徵，不是用電量'],
  ['equip_estimated_kwh', 'electricity', '設備推估用電', 'estimate', 'estimate', 'kWh', '功率×時數推估，品質等級低於表計'],
  ['chiller_load_rth', 'electricity', '冰水主機總負荷', 'load', 'interval', 'RTh', '冰水主機月總負荷（冷凍噸時）；效率＝耗電量 ÷ 總負荷'],
  // 油
  ['oil_purchase_l', 'oil', '燃油採購／入庫量', 'purchase', 'transaction', 'L', '採購量不等於消耗量'],
  ['oil_issue_l', 'oil', '燃油領用量', 'issue', 'transaction', 'L', ''],
  ['oil_consumption_l', 'oil', '燃油消耗量', 'consumption', 'interval', 'L', '加油量視為消耗（公務車）或依存量平衡推算（儲槽）'],
  ['oil_stock_l', 'oil', '儲槽存量', 'stock', 'stock', 'L', '期初＋入庫－期末－其他用途＝消耗'],
  ['oil_other_use_l', 'oil', '其他用途領出', 'other_use', 'transaction', 'L', ''],
  ['oil_cost_twd', 'oil', '燃油費用', 'cost', 'interval', 'TWD', ''],
  ['vehicle_odometer_km', 'oil', '里程表讀值', 'reading', 'cumulative', 'km', ''],
  ['gen_test_runtime_h', 'oil', '發電機試機運轉時數', 'runtime_test', 'interval', 'h', '試機'],
  ['gen_outage_runtime_h', 'oil', '發電機斷電運轉時數', 'runtime_outage', 'interval', 'h', '真實斷電'],
  ['gen_drill_runtime_h', 'oil', '發電機演練運轉時數', 'runtime_drill', 'interval', 'h', '演練'],
  ['lubricant_use_kg', 'oil', '潤滑油／噴霧產品使用量', 'consumption', 'interval', 'kg', '是否屬排放活動依 SDS 成分判斷'],
  // 水
  ['water_withdrawal_m3', 'water', '取水量', 'withdrawal', 'interval', 'm3', '自來水帳單、地下水取水量（不是耗水量）'],
  ['water_meter_reading_m3', 'water', '水表累積讀值', 'reading', 'cumulative', 'm3', '循環讀值、換表、回零另記'],
  ['water_metered_m3', 'water', '分表用水量', 'usage', 'interval', 'm3', '建物／科室分表'],
  ['water_cost_twd', 'water', '水費', 'cost', 'interval', 'TWD', ''],
  ['water_discharge_m3', 'water', '排水量', 'discharge', 'interval', 'm3', ''],
  ['water_consumption_m3', 'water', '耗水量', 'consumption', 'interval', 'm3', '取水－排水－其他，須說明口徑'],
  ['water_recycled_m3', 'water', '回收水量', 'recycled', 'interval', 'm3', '不可列為新取水量'],
  ['water_reused_m3', 'water', '再利用水量', 'reused', 'interval', 'm3', ''],
  ['wastewater_treated_m3', 'water', '污水處理量', 'treated', 'interval', 'm3', ''],
  ['effluent_bod_mg_l', 'water', '放流水 BOD', 'quality', 'stock', 'mg_L', ''],
  // 氣
  ['ng_consumption_m3', 'gas', '天然氣用量', 'consumption', 'interval', 'Nm3', '帳單用量'],
  ['ng_meter_reading_m3', 'gas', '氣表累積讀值', 'reading', 'cumulative', 'Nm3', ''],
  ['ng_cost_twd', 'gas', '天然氣費用', 'cost', 'interval', 'TWD', ''],
  ['ng_heat_kcal_m3', 'gas', '天然氣熱值', 'heat_value', 'stock', 'kcal', '每立方公尺千卡（帳單有載明時）'],
  ['lpg_purchase_kg', 'gas', 'LPG 採購量', 'purchase', 'transaction', 'kg', ''],
  ['lpg_consumption_kg', 'gas', 'LPG 使用量', 'consumption', 'interval', 'kg', ''],
  ['lpg_stock_kg', 'gas', 'LPG 庫存量', 'stock', 'stock', 'kg', ''],
  ['lpg_cylinders', 'gas', 'LPG 鋼瓶數', 'count', 'transaction', 'cylinder', ''],
  ['lpg_cost_twd', 'gas', 'LPG 費用', 'cost', 'interval', 'TWD', ''],
  ['ref_charge_kg', 'gas', '冷媒原始充填量（銘牌）', 'nameplate', 'stock', 'kg', '設備特徵，不等於年度逸散量'],
  ['ref_recharge_kg', 'gas', '冷媒補充量', 'recharge', 'transaction', 'kg', '維修補充，逸散量的主要依據'],
  ['ref_recovered_kg', 'gas', '冷媒回收量', 'recovered', 'transaction', 'kg', '汰換或維修回收'],
  ['insul_gas_charge_kg', 'gas', '絕緣氣體充填量（SF₆ 等）', 'nameplate', 'stock', 'kg', '僅 GCB 等氣體絕緣設備；ACB／VCB 不適用'],
  ['insul_gas_recharge_kg', 'gas', '絕緣氣體補充量', 'recharge', 'transaction', 'kg', ''],
  ['co2_purchase_kg', 'gas', 'CO₂ 鋼瓶採購量', 'purchase', 'transaction', 'kg', ''],
  ['co2_use_kg', 'gas', 'CO₂ 使用量', 'consumption', 'interval', 'kg', ''],
  ['n2o_purchase_kg', 'gas', 'N₂O 採購量', 'purchase', 'transaction', 'kg', '採購量不等於排放量'],
  ['n2o_use_kg', 'gas', 'N₂O 使用量', 'consumption', 'interval', 'kg', ''],
  ['anesthetic_use_kg', 'gas', '麻醉氣體使用量（Sevoflurane、Isoflurane 等）', 'consumption', 'interval', 'kg', '瓶數 × 容量(ml) × 比重換算公斤；標的屬性 agent 填藥名'],
  ['o2_purchase_m3', 'gas', '醫用氧氣採購量', 'purchase', 'transaction', 'Nm3', '非溫室氣體，只做供應管理'],
  ['fire_ext_charge_kg', 'gas', '滅火器藥劑量', 'nameplate', 'stock', 'kg', 'CO₂、潔淨型（HFC）滅火器'],
  ['fire_ext_refill_kg', 'gas', '滅火器換藥／使用量', 'recharge', 'transaction', 'kg', ''],
  // 營運活動（分母、化糞池）
  ['staff_count', 'activity', '員工人數（年底）', 'count', 'stock', 'person', '含全職與兼職，統計至 12/31'],
  ['staff_hours', 'activity', '員工工時', 'hours', 'interval', 'person_h', ''],
  ['outpatient_visits', 'activity', '門急診人次', 'visits', 'interval', 'visit', ''],
  ['inpatient_days', 'activity', '住院人日', 'bed_days', 'interval', 'bed_day', ''],
  ['beds', 'activity', '病床數', 'capacity', 'stock', 'bed', ''],
  ['floor_area_m2', 'activity', '樓地板面積', 'area', 'stock', 'm2', ''],
  ['aircon_area_m2', 'activity', '空調使用面積', 'area', 'stock', 'm2', '能源查核申報基本資料'],
  ['parking_area_m2', 'activity', '室內停車場面積', 'area', 'stock', 'm2', '室內樓地板面積＝總樓地板面積－室內停車場面積'],
  ['medical_staff_count', 'activity', '執業醫事人員數', 'count', 'stock', 'person', '能源查核申報「員工人數」醫院填陳報衛福部之執業醫事人員總數'],
  // 廢棄物（國健署醫院節能減碳填報）
  ['waste_general_kg', 'activity', '一般事業廢棄物產出量', 'waste', 'interval', 'kg', '清運聯單或委託清除處理紀錄'],
  ['waste_hazardous_kg', 'activity', '有害事業廢棄物產出量（含感染性）', 'waste', 'interval', 'kg', ''],
  ['waste_recycled_kg', 'activity', '資源回收量', 'waste', 'interval', 'kg', ''],
];

// 盤點項目：PRD §4.1–4.4 的子項，加上原碳盤查表拆出來的項目
const I = (code, domain, subtype, name, o = {}) => ({ code, domain, subtype, name, ...o });
export const ITEMS = [
  // 油
  I('OIL-VEH', 'oil', 'vehicle_fuel', '公務車汽柴油', {
    asset_types: ['vehicle', 'fuel_card'], metrics: ['oil_consumption_l', 'oil_cost_twd', 'vehicle_odometer_km'],
    required_data: ['加油日期', '油種', '公升數', '費用', '里程', '油單／發票'], source_hints: ['油卡紀錄', '加油發票', '派車單', '行照'],
    expected_frequency: 'monthly', special_rules: ['油卡紀錄與發票比對', '里程與油耗合理性'],
    usage_candidates: ['燃料管理', '溫室氣體盤查（範疇一 移動燃燒）', 'ESG', '車隊汰換'], ghg_ref: { scope: 1, iso: '類別一', type: 'mobile_combustion' } }),
  I('OIL-FORK', 'oil', 'machinery_fuel', '堆高機等機具用油', {
    asset_types: ['forklift', 'machinery'], metrics: ['oil_consumption_l', 'oil_cost_twd'],
    required_data: ['用油使用記錄表'], source_hints: ['用油紀錄表', '採購單'], ghg_ref: { scope: 1, iso: '類別一', type: 'mobile_combustion' } }),
  I('OIL-GEN', 'oil', 'generator_diesel', '緊急發電機柴油', {
    asset_types: ['generator', 'fuel_tank'], metrics: ['oil_stock_l', 'oil_purchase_l', 'oil_issue_l', 'oil_consumption_l', 'oil_other_use_l', 'gen_test_runtime_h', 'gen_outage_runtime_h', 'gen_drill_runtime_h'],
    required_data: ['設備位置', '發電機銘牌', '儲槽存量', '採購入庫', '領用', '試機與運轉時數'],
    source_hints: ['柴油使用紀錄', '油槽量測紀錄', '採購契約', '保養廠商維護紀錄', '試機紀錄'],
    special_rules: ['多台共用油槽時不可把同一槽補油量分別算給每台', '無獨立計量時以核准的存量平衡推估並標示品質等級', '試機、斷電、演練分開記錄'],
    usage_candidates: ['溫室氣體盤查（範疇一 固定燃燒）', '備援韌性', '燃料庫存'], ghg_ref: { scope: 1, iso: '類別一', type: 'stationary_combustion' } }),
  I('OIL-BOILER', 'oil', 'boiler_fuel', '鍋爐或機具燃油', {
    asset_types: ['boiler', 'fuel_tank', 'supply_contract'], metrics: ['oil_purchase_l', 'oil_stock_l', 'oil_consumption_l', 'oil_cost_twd'],
    required_data: ['油種', '採購', '補油', '存量', '流量'], source_hints: ['採購契約', '補油單', '流量計'], special_rules: ['採購量與實耗量分開'],
    ghg_ref: { scope: 1, iso: '類別一', type: 'stationary_combustion' } }),
  I('OIL-LUBE', 'oil', 'lubricant_spray', '潤滑油及噴霧產品（噴霧黃油、WD-40 等）', {
    asset_types: ['product'], metrics: ['lubricant_use_kg'], required_data: ['容量', '氣體種類', '數量', 'SDS'],
    source_hints: ['物質安全資料表（SDS）', '採購單', '領用紀錄'], special_rules: ['依 SDS 確認推進氣體是否為溫室氣體，不以名稱推定'],
    applicability_rules: '依 SDS 成分判斷', ghg_ref: { scope: 1, iso: '類別一', type: 'fugitive' } }),
  // 水
  I('WAT-TAP', 'water', 'tap_water', '自來水', {
    asset_types: ['water_account', 'water_meter', 'building'], metrics: ['water_withdrawal_m3', 'water_meter_reading_m3', 'water_cost_twd'],
    required_data: ['水費帳單', '度數（m³）', '計費起迄', '讀表值'], source_hints: ['自來水帳單', '總表抄表紀錄'],
    special_rules: ['帳單取水量不等於耗水量', '跨期帳單依規則分攤', '循環讀值、換表、回零、估抄另記'],
    usage_candidates: ['ESG 水資源（GRI 303）', '水足跡', '用水與成本管理', '電力、水上游排放（參照）'], ghg_ref: { scope: 3, iso: '類別四', type: 'upstream_water' } }),
  I('WAT-GROUND', 'water', 'groundwater', '地下水等其他水源', {
    asset_types: ['well', 'water_meter'], metrics: ['water_withdrawal_m3', 'water_meter_reading_m3'],
    required_data: ['取水量', '水權狀'], source_hints: ['取水量紀錄', '水權登記'] }),
  I('WAT-SUB', 'water', 'submeter', '建物／科室分表', {
    asset_types: ['water_meter'], metrics: ['water_metered_m3', 'water_meter_reading_m3'],
    required_data: ['分表讀值'], special_rules: ['總表－分表合計＝未分配／管損'] }),
  I('WAT-DIS', 'water', 'discharge', '污水與排水', {
    asset_types: ['outfall', 'wwtp'], metrics: ['water_discharge_m3', 'wastewater_treated_m3', 'effluent_bod_mg_l'],
    required_data: ['排水量', '處理方式', '檢測紀錄', '委外處理紀錄', '是否接管'], source_hints: ['污水處理單', '放流水檢測報告', '下水道接管證明'],
    special_rules: ['先確認是否自行處理或接管', '水量不等於排放量，排放另依方法量化'],
    ghg_ref: { scope: 3, iso: '類別四', type: 'wastewater' } }),
  I('WAT-RECY', 'water', 'recycled', '回收再利用水', {
    asset_types: ['recycling_system', 'water_meter'], metrics: ['water_recycled_m3', 'water_reused_m3'],
    special_rules: ['重複循環量不可列為新取水量'] }),
  I('WAT-SEPTIC', 'water', 'septic', '化糞池（逸散甲烷）', {
    asset_types: ['septic_tank'], metrics: [], required_data: ['年度員工人力工時', '就診病患人次', '住院病患人數／天數', '是否接管'],
    source_hints: ['人事室工時統計', '醫務管理統計'], special_rules: ['已接管公共污水下水道者不適用', '依方法以人數與工時計算，不以水量×任意係數'],
    applicability_rules: '確認院區用水是否接管', ghg_ref: { scope: 1, iso: '類別一', type: 'septic_ch4' } }),
  // 電
  I('ELE-GRID', 'electricity', 'grid', '外購電力', {
    asset_types: ['power_account', 'billing_point'], metrics: ['elec_purchased_kwh', 'elec_metered_kwh', 'elec_cost_twd', 'elec_peak_demand_kw', 'elec_contract_kw',
      'elec_peak_kwh', 'elec_semipeak_kwh', 'elec_satsemipeak_kwh', 'elec_offpeak_kwh', 'elec_demand_semipeak_kw', 'elec_demand_satsemipeak_kw', 'elec_demand_offpeak_kw',
      'elec_wheeled_kwh', 'elec_power_factor_pct', 'elec_contract_semipeak_kw', 'elec_contract_satsemipeak_kw', 'elec_contract_offpeak_kw'],
    required_data: ['kWh', '費用', '契約容量', '計費期間', '帳單'], source_hints: ['台電電費帳單', 'EMS', '電費繳費紀錄'],
    special_rules: ['計費區間不一定是自然月，保存原期間並另存分攤值', '帳單與 EMS 先校準邊界再比較', '計費期間跨年前後都要收集'],
    usage_candidates: ['溫室氣體盤查（範疇二）', 'ESG', '能源查核申報（附表三）', '政府機關節能填報', '成本管理'], ghg_ref: { scope: 2, iso: '類別二', type: 'purchased_electricity' } }),
  I('ELE-SUB', 'electricity', 'submeter', '院內分表', {
    asset_types: ['panel', 'power_meter', 'substation', 'building'], metrics: ['elec_metered_kwh', 'elec_meter_reading_kwh', 'elec_peak_demand_kw', 'equip_estimated_kwh'],
    required_data: ['所屬電號（上層標的）', '有無電表', '主要負載系統'],
    special_rules: ['母表與子表層級，損失與未計量部分', '累積讀值差分處理換表、歸零、缺點與倍率', '沒有電表的分盤以額定功率 × 運轉時數推估，品質等級低於表計'],
    usage_candidates: ['能源查核申報（表六 電力使用分布）', 'ISO 50001', '節能診斷'] }),
  I('ELE-HEAT', 'electricity', 'imported_heat', '外購蒸汽、熱能、冷能', {
    asset_types: ['supply_contract', 'equipment'], metrics: ['imported_energy_gj'], required_data: ['供應量（GJ 或噸蒸汽換算）', '供應商排放係數', '帳單'],
    source_hints: ['蒸汽供應契約', '區域供冷／供熱帳單'], special_rules: ['排放係數向供應商取得，沒有係數時不可估算為 0'],
    applicability_rules: '院區沒有外購蒸汽、熱能、冷能即判定不適用', ghg_ref: { scope: 2, iso: '類別二', type: 'imported_heat' } }),
  I('ELE-PV', 'electricity', 'onsite_generation', '自發自用與售電（太陽能等）', {
    asset_types: ['pv_system', 'generation_meter'], metrics: ['elec_generated_kwh', 'elec_self_used_kwh', 'elec_exported_kwh', 'elec_rec_kwh'],
    special_rules: ['避免同筆電量重複認列', '憑證另依條件，不自行扣減排放量'] }),
  I('ELE-ESS', 'electricity', 'storage', '儲能系統', {
    asset_types: ['ess'], metrics: ['ess_charge_kwh', 'ess_discharge_kwh', 'ess_soc_pct'], source_hints: ['儲能櫃 Modbus', '充放電表'],
    special_rules: ['充電與放電不可逕行互抵成組織用電'] }),
  I('ELE-EQUIP', 'electricity', 'high_load', '高耗能設備（空調、冰機、資訊機房）', {
    asset_types: ['chiller', 'cooling_tower', 'pump', 'ahu', 'fan', 'lighting', 'elevator', 'heat_pump', 'air_compressor', 'refrigeration', 'office_equipment', 'data_room', 'equipment'],
    metrics: ['equip_runtime_h', 'equip_rated_kw', 'equip_estimated_kwh', 'elec_metered_kwh', 'chiller_load_rth'],
    required_data: ['系統別', '容量與單位', '額定電功率', '數量', '年運轉時數', '製造年份'],
    usage_candidates: ['能源查核申報（表九 使用能源設備統計）', 'ISO 50001', '設備汰換', '節能診斷'] }),
  I('ELE-SYS', 'electricity', 'power_system', '變壓器與電能系統', {
    asset_types: ['transformer', 'capacitor', 'ems'], metrics: [],
    required_data: ['廠牌', '製造年份', '容量（kVA）', '型式（乾式／油式／非晶質式）', '一次／二次側電壓', '功因調整器、電容器'],
    source_hints: ['電氣設備清冊', '變壓器銘牌', '電力技術人員巡檢紀錄'], usage_candidates: ['能源查核申報（表八 電能系統資料）'] }),
  // 氣
  I('GAS-NG', 'gas', 'natural_gas', '天然氣（鍋爐、廚房爐具）', {
    asset_types: ['gas_account', 'gas_meter', 'boiler'], metrics: ['ng_consumption_m3', 'ng_meter_reading_m3', 'ng_cost_twd', 'ng_heat_kcal_m3'],
    required_data: ['用量', '費用', '計費期間', '熱值（如需）'], source_hints: ['天然氣帳單', '採購單', '氣表'],
    special_rules: ['帳單、表計、鍋爐運轉三方比對'], ghg_ref: { scope: 1, iso: '類別一', type: 'stationary_combustion' } }),
  I('GAS-LPG', 'gas', 'lpg', '液化石油氣（LPG）', {
    asset_types: ['lpg_cylinder', 'lpg_tank', 'supply_contract'], metrics: ['lpg_purchase_kg', 'lpg_consumption_kg', 'lpg_stock_kg', 'lpg_cylinders', 'lpg_cost_twd'],
    source_hints: ['採購單', '鋼瓶交付單'], special_rules: ['採購、領用、庫存分開'], ghg_ref: { scope: 1, iso: '類別一', type: 'stationary_combustion' } }),
  I('GAS-REF', 'gas', 'refrigerant', '冷媒（空調、冰水主機、飲水機、冷藏、乾燥機、公務車）', {
    asset_types: ['split_ac', 'window_ac', 'chiller', 'water_dispenser', 'refrigerator', 'dryer', 'vehicle_ac', 'inhaler'],
    metrics: ['ref_charge_kg', 'ref_recharge_kg', 'ref_recovered_kg'],
    required_data: ['設備位置', '廠牌', '型號', '銘牌照片', '冷媒種類', '充填量', '補充／回收維修單'],
    source_hints: ['設備財產清冊', '維修保養紀錄', '銘牌照片'],
    special_rules: ['銘牌充填量是設備特徵，不等於年度逸散量', 'HCFC（如 R-22）屬蒙特婁議定書管制物質，不納入京都七種溫室氣體'],
    ghg_ref: { scope: 1, iso: '類別一', type: 'fugitive_refrigerant' } }),
  I('GAS-GCB', 'gas', 'insulating_gas', '高壓電器絕緣開關（GCB 氣體斷路器）', {
    asset_types: ['gcb'], metrics: ['insul_gas_charge_kg', 'insul_gas_recharge_kg'],
    required_data: ['型式（ACB／VCB／GCB）', '絕緣氣體', '補充／維修紀錄'],
    special_rules: ['ACB（空氣）、VCB（真空）不含 SF₆；只有 GCB 才需盤查'], applicability_rules: '先確認開關型式',
    ghg_ref: { scope: 1, iso: '類別一', type: 'fugitive_sf6' } }),
  I('GAS-MED', 'gas', 'medical_gas', '醫療／工業氣體（N₂O、CO₂ 瓶、麻醉氣體、氧氣）', {
    asset_types: ['gas_cylinder', 'gas_supply', 'anesthetic'], metrics: ['n2o_purchase_kg', 'n2o_use_kg', 'co2_purchase_kg', 'co2_use_kg', 'anesthetic_use_kg', 'o2_purchase_m3'],
    source_hints: ['採購單', '氣體供應商出貨單', '領用紀錄'],
    special_rules: ['不得假定全部採購量都是排放量', '氧氣非溫室氣體，只列供應與風險管理'], ghg_ref: { scope: 1, iso: '類別一', type: 'process_gas' } }),
  I('GAS-FIRE', 'gas', 'fire_extinguisher', '消防設備（滅火器）', {
    asset_types: ['fire_extinguisher'], metrics: ['fire_ext_charge_kg', 'fire_ext_refill_kg'],
    required_data: ['類別（CO₂、ABC／KBC／BC 乾粉、潔淨型）', '數量清冊'], special_rules: ['乾粉滅火器不含溫室氣體'],
    ghg_ref: { scope: 1, iso: '類別一', type: 'fugitive' } }),
  I('GAS-WWT', 'gas', 'wastewater_gas', '污水處理相關氣體', {
    asset_types: ['wwtp'], metrics: ['wastewater_treated_m3'], special_rules: ['依處理方法判斷甲烷，非水量×任意係數'],
    ghg_ref: { scope: 1, iso: '類別一', type: 'wastewater_ch4' } }),
  // 營運活動
  I('ACT-STAFF', 'activity', 'staff', '員工人數與工時', { asset_types: ['org_activity'], metrics: ['staff_count', 'staff_hours', 'medical_staff_count'],
    required_data: ['年底員工人數（全職＋兼職，統計至 12/31）', '年度工時'], source_hints: ['人事室'] }),
  I('ACT-PATIENT', 'activity', 'patients', '就診與住院人次', { asset_types: ['org_activity'], metrics: ['outpatient_visits', 'inpatient_days'], source_hints: ['醫務管理'] }),
  I('ACT-CAP', 'activity', 'capacity', '病床與樓地板面積', { asset_types: ['org_activity'], metrics: ['beds', 'floor_area_m2', 'aircon_area_m2', 'parking_area_m2'], source_hints: ['醫務管理', '總務室', '使用執照'] }),
  I('ACT-WASTE', 'activity', 'waste', '廢棄物產出量', { asset_types: ['org_activity'], metrics: ['waste_general_kg', 'waste_hazardous_kg', 'waste_recycled_kg'],
    required_data: ['一般事業廢棄物（公斤）', '有害事業廢棄物含感染性（公斤）', '資源回收量（公斤）'], source_hints: ['事業廢棄物清運聯單', '環境部事業廢棄物申報系統', '委託清除處理契約'],
    usage_candidates: ['國健署醫院節能減碳填報', 'ESG'] }),
];

// 原碳盤查表的非油水電氣項目：保留為參照（PRD §0、§19），不塞進四大類
export const REFERENCE_ITEMS = [
  ['REF-LAND', '土地使用變更'], ['REF-UPTRANS', '上游（材料）運輸'], ['REF-DOWNTRANS', '下游（產品）運輸'],
  ['REF-COMMUTE', '員工通勤'], ['REF-VISITOR', '客戶與訪客運輸'], ['REF-TRAVEL', '員工商務旅行'],
  ['REF-PURCHASE', '上游物料採購'], ['REF-CAPEX', '年度資本財購買'], ['REF-WASTE', '廢棄物處理'],
  ['REF-LEASED', '使用租賃的設備'], ['REF-SERVICE', '其他由使用服務產生之排放'],
  ['REF-PRODUSE', '使用產品階段'], ['REF-DOWNLEASE', '下游承租的資產'], ['REF-EOL', '產品生命終止階段'],
].map(([code, name]) => I(code, 'reference', 'ghg_reference', name, { applicability_rules: '非油水電氣主入口；是否量化依報告邊界決定' }));

// ISO 14064-1:2018 類別（間接排放顯著性評估用）。類別一的土地利用變更也在這裡評估
export const ISO_CATEGORIES = {
  1: '類別一 直接排放與移除', 2: '類別二 輸入能源間接排放', 3: '類別三 運輸間接排放', 4: '類別四 組織使用產品之間接排放',
  5: '類別五 使用組織產品之間接排放', 6: '類別六 其他來源之間接排放',
};
export const SIGNIFICANCE_ITEMS = [
  ['REF-LAND', 1, '土地使用變更'], ['REF-UPTRANS', 3, '上游（材料）運輸'], ['REF-DOWNTRANS', 3, '下游（產品）運輸'], ['REF-COMMUTE', 3, '員工通勤'],
  ['REF-VISITOR', 3, '客戶與訪客運輸'], ['REF-TRAVEL', 3, '員工商務旅行'], ['REF-PURCHASE', 4, '上游物料採購'], ['REF-CAPEX', 4, '資本財'],
  ['REF-WASTE', 4, '廢棄物處理'], ['UPSTREAM-ENERGY', 4, '電力與燃料上游排放'], ['UPSTREAM-WATER', 4, '自來水上游排放'], ['WASTEWATER', 4, '（廢）污水處理（委外）'],
  ['REF-LEASED', 4, '使用租賃的設備'], ['REF-SERVICE', 4, '使用服務（諮商、清潔、維護、郵遞、銀行）'], ['REF-PRODUSE', 5, '產品使用階段'],
  ['REF-DOWNLEASE', 5, '下游承租的資產'], ['REF-EOL', 5, '產品生命終止階段'], ['OTHER-6', 6, '其他間接排放'],
];

// 原表活動來源文字 → 盤點項目（M14 匯入時用；比對用「包含」）
export const WORKBOOK_MAP = [
  ['公務車輛用油', ['OIL-VEH', 'GAS-REF']], ['公務車', ['OIL-VEH']], ['堆高機', ['OIL-FORK']], ['天然氣或LPG', ['GAS-NG', 'GAS-LPG']],
  ['空調設備', ['GAS-REF', 'ELE-EQUIP']], ['冰水主機', ['GAS-REF', 'ELE-EQUIP']], ['飲水機', ['GAS-REF']], ['冷藏設備', ['GAS-REF']],
  ['滅火器', ['GAS-FIRE']], ['緊急發電機', ['OIL-GEN']], ['化糞池', ['WAT-SEPTIC', 'ACT-STAFF', 'ACT-PATIENT']],
  ['噴霧式黃油', ['OIL-LUBE']], ['噴霧潤滑油', ['OIL-LUBE']], ['乾燥機', ['GAS-REF']], ['絕緣開關', ['GAS-GCB']], ['CO2 瓶', ['GAS-MED']],
  ['土地使用變更', ['REF-LAND']], ['外購電力', ['ELE-GRID', 'ELE-HEAT']], ['上游(材料)運輸', ['REF-UPTRANS']], ['下游(產品)運輸', ['REF-DOWNTRANS']],
  ['員工通勤', ['REF-COMMUTE']], ['客戶與訪客', ['REF-VISITOR']], ['商務旅行', ['REF-TRAVEL']], ['上游物料採購', ['REF-PURCHASE']],
  ['電力、水上游', ['ELE-GRID', 'WAT-TAP']], ['資本財', ['REF-CAPEX']], ['廢棄物', ['REF-WASTE']], ['汙水處理', ['WAT-DIS', 'GAS-WWT']],
  ['租賃的設備', ['REF-LEASED']], ['使用服務產生', ['REF-SERVICE']], ['使用產品階段', ['REF-PRODUSE']], ['下游承租', ['REF-DOWNLEASE']],
  ['生命終止', ['REF-EOL']],
];

// 標的類型中文
export const ASSET_TYPES = {
  vehicle: '公務車', fuel_card: '油卡', forklift: '堆高機', machinery: '機具', generator: '緊急發電機', fuel_tank: '油槽',
  boiler: '鍋爐', supply_contract: '供應契約', product: '產品（SDS）', water_account: '水號', water_meter: '水表', building: '建物',
  well: '水井', outfall: '排放口', wwtp: '污水處理設施', recycling_system: '回收系統', septic_tank: '化糞池',
  power_account: '台電電號', billing_point: '計費點', power_meter: '電表', substation: '變電站', pv_system: '太陽能系統',
  generation_meter: '發電計量表', ess: '儲能櫃', chiller: '冰水主機', ahu: '空調箱', data_room: '資訊機房', equipment: '設備',
  gas_account: '瓦斯帳號', gas_meter: '氣表', lpg_cylinder: 'LPG 鋼瓶', lpg_tank: 'LPG 儲槽', split_ac: '分離式冷氣',
  window_ac: '窗型冷氣', water_dispenser: '飲水機', refrigerator: '冷藏設備', dryer: '乾燥機', vehicle_ac: '公務車冷氣', inhaler: '定量噴霧吸入劑（氣喘藥品 HFA 推進劑）',
  gcb: '氣體斷路器（GCB）', ems: '能源管理系統（EMS）', panel: '分電盤', transformer: '變壓器', capacitor: '進相電容器', cooling_tower: '冷卻水塔', pump: '泵浦', fan: '送排風機',
  lighting: '照明', elevator: '電梯', heat_pump: '熱泵', air_compressor: '空壓機', refrigeration: '冷凍冷藏設備', office_equipment: '事務設備', gas_cylinder: '氣體鋼瓶', gas_supply: '氣體供應', anesthetic: '麻醉氣體', fire_extinguisher: '滅火器', org_activity: '院所營運活動',
};

// 資料工作進度（PRD §5.2）
export const WORK_STATUS = {
  to_register: '待建檔', finding_source: '找來源中', source_found: '已找到來源', collecting: '蒐集中', to_validate: '待驗證',
  discrepancy: '差異處理中', to_review: '待審核', approved: '已核准', locked: '已定版', returned: '退回補件', paused: '暫停／封存',
};
export const APPLICABILITY = { undetermined: '未判定', applicable: '適用', not_applicable: '不適用', pending: '待查證' };
export const USAGE_STATUS = { candidate: '候選用途', evaluated: '評估適用', mapped: '已對應欄位', cited: '已引用', published: '已出報告／已完成申報資料準備' };

// 標的專屬欄位（存在 attrs）：依標的類型出現在新增／編輯畫面。[鍵, 標籤, 型態, 選項, 預設, 是否收在進階]
// 用途：能源查核申報（表三、表五之二、表六～表九）、環境部匯入表單（表3）、政府機關節能填報
const SYS_OPTS = ['空調', '照明', '冷凍冷藏', '事務設備', '送排風', '給水污水', '電梯', '鍋爐', '熱泵', '壓縮空氣', '醫療設備', '資訊機房', '其他'].map((x) => [x, x]);
const CAP_UNITS = ['RT', 'kW', 'HP', 'W', 'kVA', '公噸/小時', '仟卡/小時', '公升', 'CMH'].map((x) => [x, x]);
const EQUIP_COMMON = [['qty', '數量（台）', 'number', null, 1, true], ['ratedKw', '額定電功率（kW，單台）', 'number', null, '', true], ['hoursPerYear', '年運轉時數（小時）', 'number', null, '', true],
  ['year', '製造年份（民國年）', 'number', null, '', true], ['brand', '廠牌', 'text', null, '', true], ['model', '型號', 'text', null, '', true]];
const EQUIP_FULL = [['system', '系統別', 'select', SYS_OPTS, '', false], ['equipName', '設備名稱（例：中央空調主機、冰水泵、LED 燈）', 'text', null, '', false],
  ['capacity', '設備容量', 'number', null, '', false], ['capacityUnit', '容量單位', 'select', CAP_UNITS, '', false], ...EQUIP_COMMON,
  ['inverter', '有變頻控制', 'checkbox', null, false, true], ['efficiency', '能源效率（COP、kW/RT、EER、IE 等級）', 'text', null, '', true], ['loadPct', '平均負載率（%，推估用電用）', 'number', null, '', true]];
const MOENV_ADV = [['dept', '所屬單位／部門', 'text', null, '', true], ['moenvEquipNo', '環境部設備編號（GS01、GF0001…，歷年須相同）', 'text', null, '', true],
  ['moenvEquipCode', '環境部設備代碼與名稱（覆寫預設，例：0298 發電機）', 'text', null, '', true]];
export const ASSET_ATTRS = {
  power_account: [['tariffType', '契約用電別（例：65 需量綜合(高壓)非營業用）', 'text', null, '', false], ['contractKw', '經常契約容量（kW）', 'number', null, '', false],
    ['accountName', '戶名', 'text', null, '', true], ['supplyAddress', '用電地址', 'text', null, '', true], ['industry', '行業別（電費單）', 'text', null, '', true],
    ['energyUserNo', '能源用戶編號（能源署）', 'text', null, '', true], ['contractSemiPeakKw', '半尖峰契約容量（kW）', 'number', null, '', true],
    ['contractSatSemiPeakKw', '週六半尖峰契約容量（kW）', 'number', null, '', true], ['contractOffPeakKw', '離峰契約容量（kW）', 'number', null, '', true],
    ['supplyFloorAreaM2', '供電範圍總樓地板面積（m²，多電號時必填）', 'number', null, '', true], ['supplyAcAreaM2', '供電範圍空調使用面積（m²）', 'number', null, '', true],
    ['supplyParkingAreaM2', '供電範圍室內停車場面積（m²）', 'number', null, '', true], ['supplyStaff', '供電範圍員工人數（執業醫事人員）', 'number', null, '', true],
    ['sharedMeter', '與他人共用電表', 'checkbox', null, false, true], ['militaryUnit', '列入國防部國軍部隊用戶清冊（免受節約能源目標規範，仍須能源查核申報）', 'checkbox', null, false, true], ['mergedReport', '經核准合併申報之電號（無則留空）', 'text', null, '', true],
    ['inServiceFrom', '啟用年月（新電號填，例：2026-01；之前年度的報告不列這個電號）', 'text', null, '', true]],
  panel: [['metered', '有電表', 'checkbox', null, true, false], ['system', '主要負載系統', 'select', SYS_OPTS, '', false],
    ['ratedKw', '總額定功率（kW，沒有電表時推估用）', 'number', null, '', true], ['hoursPerYear', '年運轉時數（小時，沒有電表時推估用）', 'number', null, '', true], ['loadPct', '平均負載率（%）', 'number', null, '', true]],
  power_meter: [['system', '主要負載系統', 'select', SYS_OPTS, '', true]],
  transformer: [['kva', '容量（kVA）', 'number', null, '', false], ['xfmrType', '型式', 'select', [['乾式', '乾式'], ['油式', '油式'], ['非晶質式', '非晶質式']], '', false],
    ['brand', '廠牌', 'text', null, '', true], ['year', '製造年份（民國年）', 'number', null, '', true], ['primaryKv', '一次側電壓（kV）', 'number', null, '', true], ['secondaryV', '二次側電壓（V）', 'number', null, '', true],
    ['loadDesc', '迴路名稱／負載概述', 'text', null, '', true], ['pfController', '有功因自動調整器', 'checkbox', null, false, true], ['capacitorKvar', '裝置電容器量（kVAr）', 'number', null, '', true]],
  capacitor: [['kvar', '容量（kVAr）', 'number', null, '', false]],
  generator: [['kva', '容量（kVA）', 'number', null, '', true], ['voltageV', '電壓（V）', 'number', null, '', true], ['ratedKw', '額定功率（kW）', 'number', null, '', true], ...MOENV_ADV],
  pv_system: [['capacityKw', '裝置容量（kW）', 'number', null, '', false]],
  boiler: [['boilerKind', '鍋爐種類', 'select', [['蒸汽鍋爐', '蒸汽鍋爐'], ['熱水鍋爐', '熱水鍋爐'], ['貫流式鍋爐', '貫流式鍋爐']], '', true], ['capacity', '容量（額定蒸發量或發熱量）', 'number', null, '', true],
    ['capacityUnit', '容量單位', 'select', [['公噸/小時', '公噸/小時'], ['仟卡/小時', '仟卡/小時']], '', true], ['heatUse', '熱能用途', 'select', [['房間用', '房間用'], ['洗衣房', '洗衣房'], ['廚房餐廳', '廚房餐廳'], ['消毒設備', '消毒設備'], ['溫水游泳池', '溫水游泳池'], ['其他設備', '其他設備']], '', true], ...EQUIP_COMMON, ...MOENV_ADV],
  gas_account: [['heatUse', '熱能用途', 'select', [['廚房餐廳', '廚房餐廳'], ['洗衣房', '洗衣房'], ['消毒設備', '消毒設備'], ['房間用', '房間用'], ['其他設備', '其他設備']], '', true],
    ['ngType', '天然氣種類（彰化以北多為 NG1）', 'select', [['NG1', 'NG1'], ['NG2', 'NG2']], '', true], ['supplier', '供應商', 'text', null, '', true], ...MOENV_ADV],
  vehicle: [['vehicleClass', '車種', 'select', [['小客車', '小客車'], ['小貨車', '小貨車'], ['大客車', '大客車'], ['大貨車', '大貨車'], ['機車', '機車']], '小客車', true], ...MOENV_ADV],
  lighting: [['system', '系統別', 'select', SYS_OPTS, '照明', true], ['equipName', '燈具種類（日光燈、LED 燈、複金屬燈…）', 'text', null, '', false], ['lightingSpec', '容量規格（例：20W×4）', 'text', null, '', false],
    ['area', '裝設區域', 'text', null, '', false], ['qty', '數量', 'number', null, 1, false], ['ratedKw', '單具功率（kW）', 'number', null, '', true], ['hoursPerYear', '年運轉時數（小時）', 'number', null, '', true]],
};
for (const t of ['chiller', 'cooling_tower', 'pump', 'ahu', 'fan', 'elevator', 'heat_pump', 'air_compressor', 'refrigeration', 'office_equipment', 'data_room', 'equipment']) ASSET_ATTRS[t] = EQUIP_FULL;
for (const t of ['split_ac', 'window_ac', 'water_dispenser', 'refrigerator', 'dryer', 'vehicle_ac']) ASSET_ATTRS[t] = [...EQUIP_COMMON, ...MOENV_ADV];
for (const t of ['gas_meter', 'lpg_cylinder', 'lpg_tank', 'forklift', 'machinery', 'gcb', 'gas_cylinder', 'gas_supply', 'fire_extinguisher', 'septic_tank', 'supply_contract']) ASSET_ATTRS[t] = ASSET_ATTRS[t] || MOENV_ADV;
ASSET_ATTRS.gas_meter = ASSET_ATTRS.gas_account;
ASSET_ATTRS.anesthetic = [['agent', '麻醉藥品', 'select', [['Sevoflurane', 'Sevoflurane（七氟醚）'], ['Isoflurane', 'Isoflurane（異氟醚）'], ['Desflurane', 'Desflurane（地氟醚）']], '', false],
  ['bottleMl', '單瓶容量（ml）', 'number', null, '', true], ['densityKgL', '比重（kg/L，Sevoflurane 約 1.52、Isoflurane 約 1.50、Desflurane 約 1.47）', 'number', null, '', true], ['dept', '使用單位', 'text', null, '', true]];
// 水的標的（水足跡 ISO 14046／46001：水源、主要用水單元、排放口與水質檢測；原「初始建檔 › 水足跡盤查」併到這裡）
{
  const o = (xs) => xs.map((x) => [x, x]);
  const W = (key, label, type = 'text', options = null, def = '', adv = false) => [key, label, type, options, def, adv];
  const SOURCE = [W('sourceType', '水源類型', 'select', o(['自來水', '地下水', '雨水回收', '再生水（外購）', '院內回收水', '地表水', '外購水車', '其他']), '自來水'),
    W('supplier', '供水單位'), W('freshness', '水質類別', 'select', o(['淡水', '半鹹水', '海水']), '淡水', true), W('waterBody', '取水水體／流域', 'text', null, '', true),
    W('permitVolume', '許可水量（m³/年，地下水水權）', 'number', null, '', true)];
  const UNIT = [W('unitKind', '用水單元', 'select', o(['冷卻水塔', '洗衣房', '廚房餐廳', '消毒供應（滅菌）', '血液透析', '空調加濕', '景觀灌溉', '病房與一般衛生', '純水（RO）製造', '鍋爐補水', '檢驗實驗室', '消防', '其他'])),
    W('useForm', '用水型態（蒸發、併入產品＝消耗；排入污水＝非消耗）', 'select', o(['蒸發', '併入產品或廢棄物', '排到其他流域或海', '幾乎全數排入污水（非消耗）'])),
    W('consumptionPct', '估計消耗比例（%）', 'number', null, '', true), W('significant', '主要用水（占比大或節水潛力大）', 'checkbox', null, false, true),
    W('estimatedShare', '沒有分表時估計占總取水（%）', 'number', null, '', true)];
  const QUALITY = ['pH', '水溫', 'BOD', 'COD', 'SS', '大腸桿菌群', '自由有效餘氯', '氨氮', '硝酸鹽氮', '正磷酸鹽', '總磷', '油脂', '氟鹽', '酚類', '陰離子界面活性劑', '導電度', '其他'];
  const OUT = [W('destination', '去向', 'select', o(['公共污水下水道', '自設污水處理設施後放流', '回收再利用', '委外清運', '其他'])), W('receivingBody', '承受水體或下水道系統'),
    W('permitNo', '排放許可或納管文號'), W('treatment', '處理方式', 'text', null, '', true),
    W('qualityParams', `水質檢測項目（頓號分隔；醫院放流水：${QUALITY.slice(0, 7).join('、')}）`, 'text', null, '', true),
    W('qualityFrequency', '檢測頻率', 'select', o(['每月', '每季', '每半年', '每年', '其他']), '', true), W('qualityLimits', '項目上下限（例：pH 6–9、BOD 30）', 'text', null, '', true),
    W('qualityBasis', '依據（排放許可字號、納管標準）', 'text', null, '', true)];
  ASSET_ATTRS.water_account = [...SOURCE, ...(ASSET_ATTRS.water_account || [])];
  ASSET_ATTRS.well = SOURCE;
  ASSET_ATTRS.water_meter = UNIT;
  ASSET_ATTRS.outfall = OUT;
  ASSET_ATTRS.wwtp = [...OUT, ...MOENV_ADV];
  ASSET_ATTRS.recycling_system = [W('recycleUse', '回收水用途（沖廁、澆灌、冷卻水塔補水…）')];
}
// chiller 同時是冷媒設備（GAS-REF）與高耗能設備（ELE-EQUIP）：兩邊都問設備規格與環境部欄位
ASSET_ATTRS.chiller = [...EQUIP_FULL, ...MOENV_ADV];

// 政府機關及學校節約能源填報網站（ea01.moeaea.gov.tw/e0402）各填報頁的欄位：照明、空調、公用設備、資訊機房、EMS、高壓用電、公務車輛、用油
const GOV = (key, label, type = 'text', options = null, def = '') => [key, label, type, options, def, true];
const YEAR_ADV = GOV('installYear', '設置年份（西元年）', 'number');
const INVEST = GOV('investTwd', '投資金額（元，整批）', 'number');
const USAGE = GOV('usagePct', '使用率（%，例：100 盞平時開 80 盞填 80）', 'number');
const AC_NAMES = ['分離式冷氣機', '箱型冷氣機', '窗型冷氣機', '中央空調主機', '區域馬達', '冷卻水塔風扇馬達', '其他'].map((x) => [x, x]);
const AC_GOV = [GOV('govAcName', '空調名稱（節能填報網站）', 'select', AC_NAMES), GOV('acForm', '空調型式（例：分離式、箱型）'), GOV('coolingKw', '每台冷房能力（kW）', 'number'),
  GOV('energyLabel', '能源效率分級（1～5 級）', 'select', [1, 2, 3, 4, 5].map((n) => [String(n), `${n} 級`])), GOV('setTempC', '室內冷氣設定溫度（℃）', 'number'), USAGE, YEAR_ADV, INVEST,
  GOV('supplyTempC', '中央空調主機出水溫度（℃）', 'number'), GOV('returnTempC', '中央空調主機回水溫度（℃）', 'number')];
const PUBLIC_CATS = ['電冰箱', '影印機', '飲水機', '開飲機', '電腦', '咖啡機', '水泵', '空壓機', '電梯', '熱泵', '其他'].map((x) => [x, x]);
const PUBLIC_GOV = [GOV('govPublicCat', '公用設備類別（節能填報網站）', 'select', PUBLIC_CATS), YEAR_ADV, INVEST, GOV('elevatorFloors', '電梯使用樓層')];
const add = (types, extra) => { for (const t of types) { const cur = ASSET_ATTRS[t] || []; ASSET_ATTRS[t] = [...cur, ...extra.filter((e) => !cur.some((c) => c[0] === e[0]))]; } };
add(['split_ac', 'window_ac', 'chiller', 'ahu', 'cooling_tower', 'fan'], AC_GOV);
add(['pump', 'air_compressor', 'elevator', 'heat_pump', 'office_equipment', 'refrigeration', 'water_dispenser', 'refrigerator', 'equipment'], PUBLIC_GOV);
add(['lighting'], [GOV('lampName', '燈具名稱', 'select', ['LED', '燈管', '平板燈', '燈泡', '水銀燈泡', '白熾燈泡', '省電燈泡', '鹵素燈泡', '複金屬燈', '圓形燈管', '其他'].map((x) => [x, x])),
  GOV('lampForm', '燈具型式（例：T8/T5(LED燈管)）'), GOV('lampType', '燈具類型', 'select', ['單支(山形、格柵等)', '雙支(山形、格柵等)', '三支', '四支'].map((x) => [x, x])),
  GOV('lampSize', '燈具尺寸（例：2尺、4尺）'), GOV('installYm', '設置年月（YYYY-MM）'), USAGE, INVEST]);
add(['data_room'], [GOV('roomAreaM2', '主機所在空間面積（m²）', 'number'), GOV('auxAreaM2', '附屬設施所在空間面積（m²）', 'number'), GOV('racks', '機櫃數量', 'number'),
  GOV('roomAc', '主要空調', 'select', ['中央空調', '箱型冷氣', '分離式冷氣', '窗型冷氣', '無使用空調'].map((x) => [x, x])), GOV('ownMeter', '獨立電表記錄機房總用電', 'checkbox', null, false)]);
add(['ems'], [['emsLocation', '系統主機設置地點', 'select', [['機關學校內', '機關學校內'], ['雲端採租賃制', '雲端採租賃制']], '', false], ['installYear', '建置年份（西元年）', 'number', null, '', false],
  ['emsFunctions', '系統功能（用能可視化、自動記錄用能歷史、遠端啟停、遠端設定溫度、設備排程、契約容量管理、參與需量反應）', 'text', null, '', false],
  ['emsTargets', '主要記錄標的（主電表、分棟分表、空調、冰水主機、照明）', 'text', null, '', false], GOV('maintainer', '維護廠商'), GOV('investTwd', '投資金額（元）', 'number')]);
add(['transformer'], [GOV('efficiencyPct', '變壓器效率（%）', 'number'), GOV('tempC', '變壓器溫度（℃）', 'number'),
  GOV('condition', '評判結果', 'select', ['良好', '劣化', '待修檢查', '不良'].map((x) => [x, x])), GOV('maintainer', '維護或保養廠商')]);
add(['power_account'], [GOV('buildingName', '電號所在建物名稱'), GOV('holding', '持有情形', 'select', ['自有', '合署', '租賃', '由其他單位申報'].map((x) => [x, x]), '自有'),
  GOV('govSharePct', '分攤比例（%，與其他單位共用時）', 'number', null, 100), GOV('govDeductKwh', '非機關學校業務用電扣除（度／年）', 'number'), GOV('govProjectDeductKwh', '專案扣除用電度數（度／年）', 'number'),
  GOV('supplyVoltageV', '供電電壓（V，高壓用電場所）', 'number'), GOV('loadHp', '用電設備容量：動力（hp）', 'number'), GOV('loadHeatKw', '用電設備容量：電熱（kW）', 'number'), GOV('loadLightKw', '用電設備容量：電燈（kW）', 'number')]);
add(['vehicle'], [GOV('govKind', '種類', 'select', ['公務用車', '醫療機構', '工程', '其他'].map((x) => [x, x]), '醫療機構'),
  GOV('carType', '車種', 'select', ['小型汽車(油車)', '大型汽車(油車)', '特殊車輛(油車)', '機車(油車)', '電動車', '油電混合車'].map((x) => [x, x]), '小型汽車(油車)'),
  GOV('licenseType', '行照車種（例：小客車、小(客)貨車、大客車）'), GOV('fuelCustomerNo', '購油客戶編號（2 碼英文＋7 碼數字）'), GOV('oilSupplier', '購油類型', 'select', ['台灣中油', '台塑石油', '自購油', '油摺'].map((x) => [x, x])), GOV('year', '出廠年份（西元年）', 'number'), GOV('displacementCc', '排氣量（c.c.）', 'number')]);
add(['generator', 'forklift', 'machinery', 'fuel_tank', 'fuel_card'], [GOV('fuelCustomerNo', '購油客戶編號（2 碼英文＋7 碼數字）'), GOV('oilSupplier', '購油類型', 'select', ['台灣中油', '台塑石油', '自購油', '油摺'].map((x) => [x, x]))]);
