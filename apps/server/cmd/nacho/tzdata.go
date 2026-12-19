package main

// The time zones of workflows (docs/specification.md 3.25) are known whatever the image holds: the database of the
// standard library is in the binary, and the system's is preferred where there is one.
import _ "time/tzdata"
