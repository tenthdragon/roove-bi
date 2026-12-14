# Automatic Warehouse stock checks

A separate systemd timer runs the check every 15 minutes at minutes 04, 19, 34
and 49, 20 seconds past the minute in Asia/Jakarta. It checks active workspaces
sequentially, including those without a Warehouse sheet connection. Opening
Gudang only reads the latest report for the authorized workspace. The panel
refreshes every five minutes while visible and on return to the page.

## What the result means

For each active product, compare the sum of positive active batch quantities
with the sum of all signed Ledger quantities, including transactions without a
batch. The signed gap is Batch minus Ledger. An absolute gap above 0.000001 in
the product's own unit is flagged. Active batches below −0.000001 are counted
separately even when the visible total matches. Never sum across units.

The first successful scan establishes the baseline independently for each
workspace. Baseline issues remain visible. A new or reopened issue is marked
Baru. A change to the gap, negative count or negative quantity is marked
Berubah. Classifications persist across unchanged scans until the issue clears
or changes again. The panel shows the most recent change time. Journal entries
count new or changed issues on that run only. Resolved products drop out of the
next report. One latest report is stored per workspace.

A scan can observe an in-progress multi-step operation. Check again after the
next scan and compare lot codes, physical counts and subsequent movements before
authorizing any adjustment. The job does not correct stock or send messages.

## Install on an authorized production release

Follow [the release runbook](development-staging-production.md) under the
release lock. Apply only `20261214131619_warehouse_stock_checks.sql` after
checking migration history. Save any previous matching unit files and timer
state for rollback. After switching to the verified release, run as root:

```sh
cd /var/www/releases/roove-bi/current
unit=roove-bi-warehouse-stock-check
systemd-analyze verify "deploy/digitalocean/$unit.service" "deploy/digitalocean/$unit.timer"
install -m 0644 "deploy/digitalocean/$unit.service" "deploy/digitalocean/$unit.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl start "$unit.service"
journalctl -u "$unit.service" -n 20 --no-pager
systemctl enable --now "$unit.timer"
systemctl list-timers --all "$unit.timer"
```

Verify the first report against independent workspace-scoped totals in
`v_warehouse_stock_balance`, `v_warehouse_batch_stock` and negative active
`warehouse_batches`. Check the time, signed quantities and units in Gudang.
Confirm that the next timer run advances checked_at. Record the deployed
commit, migration version, unit hashes and first scan time. No new credentials
are needed. The service uses the release environment as the roove user.

## Failure and rollback

A failed workspace keeps the last successful result. Missing results and
failed reads are shown separately. Results over 35 minutes old carry a stale
warning. Inspect the service journal and timer state. A nonzero service exit
can mean only one workspace failed. Re-run the service after resolving the
error. The scan requires service-role access.

Before rolling back to a release without the script, disable and stop the
timer with `systemctl disable --now roove-bi-warehouse-stock-check.timer`
and wait for the oneshot service to finish. Restore previous unit files and
timer state if applicable and reload systemd. Retain reports for diagnosis.
The additive table and RPC are independent of the existing stock write paths.
