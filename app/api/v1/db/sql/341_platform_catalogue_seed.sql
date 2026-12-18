-- =============================================================================
-- 341_platform_catalogue_seed.sql: the first catalogue.
-- -----------------------------------------------------------------------------
-- Source: docs/growth/data/{features,systems,plans}.json and the Revenue Model rate
-- card. Every plan is loaded as a DRAFT, so nothing can be sold or charged.
-- `built` is true only where working code exists today. Nothing is switched on.
-- =============================================================================

INSERT INTO platform.capability (sort, id, kind, name, summary, state, built, depends_on, credits, unit, limits_text) VALUES
-- scans
(101,'scan.optical','scan','Crop-health scan','Crop greenness for every zone from free Sentinel-2 images, on each clear pass.','testing',true,'{}',1,'per_50_acres_pass',
 'A greenness index, not a diagnosis. Cloudy passes give no reading. Not yet checked against field measurements. Zones under a quarter hectare are too small.'),
(102,'scan.radar','scan','Flood and crop-loss scan','Standing water and sudden change, seen through cloud.','planned',false,'{}',1,'per_50_acres_pass',''),
(103,'scan.thermal','scan','Water-use and heat scan','How much water the crop used and where it runs hot.','planned',false,'{}',2,'per_50_acres_pass',''),
(104,'scan.weather','scan','Weather and calendar','Forecasts, rain totals, frost and heat units for each farm.','planned',false,'{}',NULL,NULL,''),
(105,'scan.land','scan','Public land data','Soil, slope, drainage paths, crop history and flood zones.','planned',false,'{}',NULL,NULL,''),
(106,'scan.structures','scan','Buildings and field outlines','Finds field edges, buildings, tunnels and ponds.','planned',false,'{}',NULL,NULL,''),
(107,'scan.sharp','scan','Sharp image','A detailed commercial image of one farm.','planned',false,'{}',490,'each',''),
(108,'scan.forecast','scan','Forecasts','Where crop health, yield and harvest timing are heading.','planned',false,'{scan.optical,scan.weather}',NULL,NULL,''),
(109,'scan.regional','scan','Regional outlook','Monthly conditions across a whole sourcing region.','planned',false,'{}',NULL,NULL,''),
(110,'scan.daily','scan','Daily imagery','A look nearly every day, so events get a date.','planned',false,'{}',3,'acre_month',''),
(111,'scan.lband','scan','Soil moisture under crops','Soil moisture on large fields from long-wave radar.','planned',false,'{}',NULL,NULL,''),
(112,'scan.hyperspectral','scan','Leaf and soil chemistry screen','Hints of soil minerals and leaf nitrogen, as a prompt to test.','planned',false,'{}',NULL,NULL,''),
(113,'scan.capture','scan','Order a new image','A new image for a date you choose.','planned',false,'{}',NULL,NULL,''),
-- features
(1,'farm-setup','feature','Farm setup','Add farms, parcels and zones.','testing',true,'{}',NULL,NULL,''),
(2,'auto-trace','feature','Automatic field outlines','Find a field from an address or a map click.','testing',true,'{}',NULL,NULL,'Needs the gateway. When it is unreachable, outlines are drawn by hand.'),
(3,'twin-layers','feature','Farm map layers','Your farm on satellite imagery, with its boundaries and zones.','testing',true,'{}',NULL,NULL,''),
(4,'twin-objects','feature','Buildings and equipment on the map','Place buildings, equipment and notes on the farm map.','testing',true,'{}',NULL,NULL,'Saved only in this browser for now.'),
(5,'crop-health','feature','Crop health','Each zone''s greenness over the season, and what changed.','testing',true,'{scan.optical}',NULL,NULL,
 'A sharp drop is held back until a second clear pass agrees. Two hazy passes in a row can still mislead it.'),
(6,'water-map','feature','Water, flood and drainage map','Where water collects and how long it stays.','planned',false,'{scan.radar,scan.land}',NULL,NULL,''),
(7,'land-profile','feature','Soil and land profile','What your land is made of, filled in when you draw it.','planned',false,'{scan.land}',NULL,NULL,''),
(8,'weather-alerts','feature','Weather, frost and spray alerts','Frost, heat, wind and rain warnings, and good spray windows.','planned',false,'{scan.weather}',NULL,NULL,''),
(9,'zone-rules','feature','Zone rules','Say what is normal in a zone and be told when it is not.','planned',false,'{crop-health}',NULL,NULL,''),
(10,'change-alerts','feature','Change alerts','A message when a zone changes.','planned',false,'{zone-rules}',NULL,NULL,''),
(11,'action-cards','feature','Action cards','What to do about an alert, and what it costs to wait.','planned',false,'{change-alerts}',NULL,NULL,''),
(12,'fix-check','feature','Did the fix work?','Compares the zone before and after you act.','planned',false,'{crop-health}',NULL,NULL,''),
(13,'reports','feature','Reports','Reports you can read, schedule and share.','testing',true,'{}',NULL,NULL,''),
(14,'irrigation-planning','feature','Irrigation planning','How much water each zone needs.','planned',false,'{scan.thermal,scan.weather}',NULL,NULL,''),
(15,'stewardship','feature','Stewardship and compliance proof','Evidence of cover crops, tillage and other practices.','planned',false,'{scan.optical}',NULL,NULL,''),
(16,'buyer-portfolio','feature','Buyer portfolio','All your supplier farms in one view.','testing',true,'{}',NULL,NULL,'Risk scores are not calculated yet.'),
(17,'livestock','feature','Pasture and livestock tools','Forage, grazing days and heat warnings for animals.','planned',false,'{scan.weather,scan.land}',NULL,NULL,''),
(18,'orchard','feature','Orchard and vineyard tools','Block vigor, frost by block and missing trees.','planned',false,'{scan.optical}',NULL,NULL,''),
(19,'certainty-labels','feature','Certainty and freshness labels','How sure each number is, and how old.','planned',false,'{}',NULL,NULL,''),
(20,'assistant','feature','Ask in plain words','Questions about your farm, answered from its own data.','planned',false,'{}',NULL,NULL,''),
(21,'sharp-imagery','feature','Sharp imagery on demand','Buy a detailed image of your farm.','planned',false,'{scan.sharp}',NULL,NULL,''),
(22,'partner-shelf','feature','Partner shelf','Products and services that fit what your farm needs.','planned',false,'{}',NULL,NULL,''),
(24,'gateway-scan','feature','Detailed farm scan','A deeper scan that fills in the farm map.','planned',true,'{}',NULL,NULL,'Needs the gateway, which is not reachable today.'),
-- reports
(201,'report.field','report','Field health snapshot','Zones, crop health and alerts for one farm over a period.','testing',true,'{reports}',90,'each',
 'Carries the limits of each reading it includes.'),
(202,'report.executive','report','Executive summary','One farm in the context of your whole supplier portfolio.','testing',true,'{reports,buyer-portfolio}',NULL,NULL,'Risk scores are not calculated yet.'),
(203,'report.land','report','Soil and land profile of another farm','Soil, slope, drainage and crop history for land you do not run.','planned',false,'{reports,land-profile}',190,'each',''),
(204,'report.season','report','Season review','How the season went, zone by zone.','planned',false,'{reports,crop-health}',290,'each',''),
(205,'report.lender','report','Lender field report','Evidence for a lender about one field.','planned',false,'{reports,crop-health}',1490,'each',''),
(206,'report.passport','report','Field passport','A field''s history in one document.','planned',false,'{reports,crop-health}',1990,'each',''),
(207,'report.verification','report','Practice verification','Checks that a farming practice was followed.','planned',false,'{reports,stewardship}',10,'acre',''),
(208,'report.attention','report','Fields requiring attention','Which fields need action first.','planned',false,'{reports,change-alerts}',NULL,NULL,''),
(209,'report.command','report','Operations command center','The morning view: what needs action and what is at risk.','planned',false,'{reports,buyer-portfolio,change-alerts}',NULL,NULL,''),
(210,'report.growth','report','Season growth curve','Whether the crop is tracking a normal season.','planned',false,'{reports,crop-health}',NULL,NULL,''),
(211,'report.change','report','Vegetation change','What changed since last week.','planned',false,'{reports,crop-health}',NULL,NULL,''),
(212,'report.stress','report','Heat and crop stress','Zones under stress.','planned',false,'{reports,scan.thermal}',NULL,NULL,''),
(213,'report.yield','report','Yield estimate','A likely range for the harvest.','planned',false,'{reports,scan.forecast}',NULL,NULL,''),
(214,'report.drainage','report','Water pooling and drainage','Where water will collect after rain.','planned',false,'{reports,water-map}',NULL,NULL,''),
(215,'report.flood','report','Flood and standing water','Which areas are under water.','planned',false,'{reports,scan.radar}',NULL,NULL,''),
(216,'report.allweather','report','All-weather change watch','What changed while it was cloudy.','planned',false,'{reports,scan.radar}',NULL,NULL,''),
(217,'report.contract','report','Contract and quota risk','Whether a supplier is likely to deliver.','planned',false,'{reports,report.yield}',NULL,NULL,'')
ON CONFLICT (id) DO NOTHING;

INSERT INTO platform.capability (sort, id, kind, name, summary, visible)
VALUES (23,'internal','feature','Behind the scenes','Backups, monitoring and other work customers do not see.',false)
ON CONFLICT (id) DO NOTHING;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('scan.optical','tests','9 reader tests and a live comparison with the December 2026 probe, 2026-12-17.'),
('crop-health','tests','Crop-health integration and drop-check tests, 2026-12-17.')
ON CONFLICT DO NOTHING;

INSERT INTO platform.plan_version (plan_key, version, sort, name, audience, price, limits, credits) VALUES
('trial',1,1,'Free trial','Any farm trying the product',
 '{"free_days":14,"card_required":true}',
 '{"farms":1,"zone_acres":10,"zones":3,"users":1}',
 '{"once":50}'),
('starter',1,2,'Basic','Market gardens and small farms',
 '{"monthly":19,"yearly":180}',
 '{"farms":1,"farm_acres":25,"zones":10,"users":2,"history_years":2}',
 '{"per_month":100}'),
('growth',1,3,'Pro','Working farms up to 2,000 acres',
 '{"yearly_by_acres":[{"up_to":160,"yearly":420},{"up_to":640,"yearly":720},{"up_to":2000,"yearly":1380}]}',
 '{"farm_acres":2000,"users":5,"history_years":5}',
 '{"per_month_by_acres":[{"up_to":160,"credits":150},{"up_to":640,"credits":300},{"up_to":2000,"credits":700}]}'),
('enterprise',1,4,'Business','Large and multi-site operations',
 '{"yearly_per_acre":1,"yearly_minimum":2400}',
 '{}',
 '{"per_acre_year":5,"month_minimum":1000}'),
('buyer',1,5,'Buyer portfolio','Anyone monitoring farms they do not run',
 '{"yearly_per_supplier_farm":90,"first_farms":250,"yearly_per_farm_after":60,"yearly_minimum":12000}',
 '{"users":10}',
 '{"per_supplier_farm_year":300}')
ON CONFLICT DO NOTHING;

-- What each plan includes. Letters: t trial, s Basic, g Pro, e Business, b Buyer.
INSERT INTO platform.plan_capability (plan_version_id, capability_id)
SELECT p.id, m.cap
  FROM (VALUES
    ('farm-setup','tsgeb'),('auto-trace','tsgeb'),('twin-layers','tsgeb'),('twin-objects','tsge'),
    ('crop-health','tsgeb'),('water-map','tsgeb'),('land-profile','tsgeb'),('weather-alerts','tsgeb'),
    ('zone-rules','tsgeb'),('change-alerts','sgeb'),('action-cards','tsge'),('fix-check','ge'),
    ('reports','tsgeb'),('irrigation-planning','ge'),('stewardship','tsgeb'),('buyer-portfolio','eb'),
    ('livestock','tsge'),('orchard','sge'),('certainty-labels','tsgeb'),('assistant','ge'),
    ('sharp-imagery','tsgeb'),('partner-shelf','tsge'),('gateway-scan','ge'),
    ('scan.optical','tsgeb'),('scan.radar','sgeb'),('scan.thermal','geb'),('scan.weather','tsgeb'),
    ('scan.land','tsgeb'),('scan.structures','tsgeb'),('scan.sharp','tsgeb'),('scan.forecast','eb'),
    ('scan.regional','eb'),('scan.daily','ge'),('scan.lband','e'),('scan.hyperspectral','e'),('scan.capture','e'),
    ('report.field','tsgeb'),('report.executive','eb'),('report.land','tsgeb'),('report.season','tsgeb'),
    ('report.lender','sgeb'),('report.passport','sgeb'),('report.verification','geb'),('report.attention','geb'),
    ('report.command','eb'),('report.growth','geb'),('report.change','geb'),('report.stress','geb'),
    ('report.yield','eb'),('report.drainage','geb'),('report.flood','sgeb'),('report.allweather','eb'),('report.contract','eb')
  ) AS m(cap, plans)
  JOIN (VALUES ('trial','t'),('starter','s'),('growth','g'),('enterprise','e'),('buyer','b')) AS l(plan_key, letter)
    ON position(l.letter IN m.plans) > 0
  JOIN platform.plan_version p ON p.plan_key = l.plan_key AND p.version = 1
ON CONFLICT DO NOTHING;

INSERT INTO platform.setting (key, value) VALUES
('credit_packs','[{"credits":500,"usd":50},{"credits":2500,"usd":225},{"credits":10000,"usd":800}]')
ON CONFLICT DO NOTHING;

-- The two demo buyers test everything that is in testing.
UPDATE iam.tenant SET plan = 'buyer' WHERE slug IN ('demo-buyer','acme-produce');
INSERT INTO platform.capability_tester (capability_id, tenant_id)
SELECT c.id, t.id FROM platform.capability c, iam.tenant t
 WHERE c.state = 'testing' AND t.slug IN ('demo-buyer','acme-produce')
ON CONFLICT DO NOTHING;
