CREATE TABLE `route_rule_firings` (
	`rule_id` text NOT NULL,
	`user_id` text NOT NULL,
	`arrived_at` integer NOT NULL,
	`fired_at` integer NOT NULL,
	PRIMARY KEY(`rule_id`, `arrived_at`),
	FOREIGN KEY (`rule_id`) REFERENCES `route_rules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `route_rule_firings_user_id_idx` ON `route_rule_firings` (`user_id`);--> statement-breakpoint
CREATE TABLE `route_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`steps` text NOT NULL,
	`max_stops` integer DEFAULT 0 NOT NULL,
	`within_seconds` integer,
	`is_enabled` integer DEFAULT 1 NOT NULL,
	`created_at` text DEFAULT (datetime('now')),
	`updated_at` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE INDEX `route_rules_user_id_idx` ON `route_rules` (`user_id`);