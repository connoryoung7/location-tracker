DELETE FROM area_events WHERE id NOT IN (SELECT MIN(id) FROM area_events GROUP BY user_id, area_id, type, tst);
--> statement-breakpoint
DELETE FROM locations WHERE id NOT IN (SELECT MIN(id) FROM locations GROUP BY tid, tst, lat, lon);
--> statement-breakpoint
CREATE UNIQUE INDEX `area_events_identity` ON `area_events` (`user_id`,`area_id`,`type`,`tst`);--> statement-breakpoint
CREATE UNIQUE INDEX `locations_identity` ON `locations` (`tid`,`tst`,`lat`,`lon`);