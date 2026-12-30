package chat

import "time"

// SetNow replaces the clock of the service.
func (s *Service) SetNow(now func() time.Time) { s.now = now }
