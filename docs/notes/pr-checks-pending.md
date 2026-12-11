# Pending checks after a failure

On PR Overview, a failure sets the checks card's icon and keeps the Fix action available.
The folded list keeps both failures and pending checks in the daemon's display order.
The count says “pending” because it includes running and queued jobs. Each row still
shows its elapsed time or “queued”. Workflows awaiting approval keep their own card.

“All N checks” reveals the rest. On a failing card, “Show less” returns to the mixed
list. If all checks are already visible, the toggle disappears unless the list is
incomplete and expanding it reveals the missing-checks notice.

The mock and component fixtures for #145 follow the daemon's status order so expanding
adds passed and skipped checks below the visible rows. The refresh test on #163 covers
the first failure arriving while two other checks are still pending.
