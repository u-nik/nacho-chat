package lockorder

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// ReadSchema reads what the check has to know of a database: which columns name a row, and what the functions do. An
// index that is unique for some of the rows only (create unique index … where …) names none.
func ReadSchema(ctx context.Context, conn *pgx.Conn) (Schema, error) {
	schema := Schema{Keys: map[string][][]string{}, Functions: map[string]string{}}
	var table, name, body string
	var columns []string
	rows, err := conn.Query(ctx, `
		select c.relname, array_agg(a.attname::text order by k.position)
		from pg_index i
		join pg_class c on c.oid = i.indrelid
		cross join unnest(i.indkey::smallint[]) with ordinality as k(number, position)
		join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.number
		where i.indisunique
		  and i.indexprs is null
		  and i.indpred is null
		  and c.relnamespace in (select oid from pg_namespace where nspname in ('public', 'river'))
		group by c.relname, i.indexrelid, i.indisprimary
		order by c.relname, i.indisprimary desc, i.indexrelid`)
	if err != nil {
		return schema, fmt.Errorf("read keys: %w", err)
	}
	if _, err := pgx.ForEachRow(rows, []any{&table, &columns}, func() error {
		schema.Keys[table] = append(schema.Keys[table], append([]string{}, columns...))
		return nil
	}); err != nil {
		return schema, fmt.Errorf("read keys: %w", err)
	}
	rows, err = conn.Query(ctx, "select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace")
	if err != nil {
		return schema, fmt.Errorf("read functions: %w", err)
	}
	if _, err := pgx.ForEachRow(rows, []any{&name, &body}, func() error {
		schema.Functions[name] = body
		return nil
	}); err != nil {
		return schema, fmt.Errorf("read functions: %w", err)
	}
	return schema, nil
}
