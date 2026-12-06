package loadtest

import (
	"fmt"
	"io"
	"slices"
	"time"
)

// Print writes the report for people. failed says that something went wrong on the way: an error, a
// connection that did not open or broke, a message or notification that did not reach every connection. missed says that a
// p95 lies above its target.
func Print(w io.Writer, r Report) (failed, missed bool) {
	verdict := func(p95, target time.Duration) string {
		if p95 > target {
			missed = true
			return "über dem Ziel von " + ms(target)
		}
		return "Ziel " + ms(target) + " gehalten"
	}
	_, _ = fmt.Fprintf(w, "\nVerbindungen   %d von %d offen, %d unterwegs abgebrochen; Aufbau p95 %s\n",
		r.Connected, r.Members, r.ConnectionsLost, ms(r.Connect.P95))
	_, _ = fmt.Fprintf(w, "Nachrichten    %d gesendet, %d gescheitert; Senden p50 %s, p95 %s\n",
		r.Sent, r.SendFailures, ms(r.Send.P50), ms(r.Send.P95))
	_, _ = fmt.Fprintf(w, "Zustellung     %d von %d; p50 %s, p95 %s, p99 %s, längste %s: %s\n",
		r.Delivery.Count, r.Expected, ms(r.Delivery.P50), ms(r.Delivery.P95), ms(r.Delivery.P99), ms(r.Delivery.Max),
		verdict(r.Delivery.P95, Targets.Delivery))
	if r.Mentions > 0 {
		_, _ = fmt.Fprintf(w, "Benachrichtigt %d von %d aus %d Nachrichten an @channel; p50 %s, p95 %s, p99 %s, längste %s\n",
			r.Notification.Count, r.NotificationsExpected, r.Mentions, ms(r.Notification.P50), ms(r.Notification.P95),
			ms(r.Notification.P99), ms(r.Notification.Max))
	}
	names := make([]string, 0, len(r.Reads))
	for name := range r.Reads {
		names = append(names, name)
	}
	slices.Sort(names)
	for _, name := range names {
		s := r.Reads[name]
		if s.Count == 0 {
			continue
		}
		_, _ = fmt.Fprintf(w, "Lesen %-14s %d; p50 %s, p95 %s: %s\n", name, s.Count, ms(s.P50), ms(s.P95), verdict(s.P95, Targets.Read))
	}
	_, _ = fmt.Fprintf(w, "Lesen gescheitert %d\n", r.ReadFailures)
	for _, err := range r.Errors {
		_, _ = fmt.Fprintf(w, "Erster Fehler  %s\n", err)
	}
	failed = len(r.Errors) > 0 || r.Connected < r.Members || r.ConnectionsLost > 0 || r.SendFailures > 0 ||
		r.ReadFailures > 0 || r.Delivery.Count < r.Expected || r.Notification.Count < r.NotificationsExpected
	return failed, missed
}

func ms(d time.Duration) string { return fmt.Sprintf("%d ms", d.Milliseconds()) }
