# Visit dashboard

Open **Visit dashboard** on the map for the selected tracker and date range. With no explicit range, the
dashboard starts on Monday of the current week in the viewer’s time zone. Select a place or day to inspect its
intervals. The table also gives the values plotted by the bars.

Visits are derived on read from confirmed area events ordered by timestamp and database ID. Replacing events
during recompute immediately updates reports. Each tracker ID has its own history. A fix is identified by
tracker ID, timestamp, latitude and longitude, preserving distinct positions reported within one second. A
late fix triggers a full ordered replay under the user lock. Replay replaces SQL events without publishing
notifications.

Both JSON endpoints accept a tracker in `userId`, Unix seconds in `from` (inclusive) and `to` (exclusive), an
IANA zone in `tz` and an optional `areaId`. Use `/analytics/summary` for area and local-day totals. Use
`/visits` for intervals, following the returned `nextCursor` as `cursor` until null. Event IDs identify the
source rows in the current history and may change after recompute.

Durations are seconds. Daily totals count the union of intervals. Area totals include time shared with other
areas. Arrivals count entries inside the window. An open visit ends provisionally at the most recent stored
fix for reporting purposes. An unmatched exit is visible as a zero-duration diagnostic. Calculation revision 1
uses all stored fixes as observations.
