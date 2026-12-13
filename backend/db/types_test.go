package db

import "testing"

func TestSQLFamilyAndHelpers(t *testing.T) {
	mysqlTypes := []string{"mysql", "mariadb", "tidb", "oceanbase", "doris", "starrocks"}
	for _, dt := range mysqlTypes {
		if !IsMySQLFamily(dt) {
			t.Errorf("IsMySQLFamily(%q) = false, want true", dt)
		}
		if IsPostgresFamily(dt) {
			t.Errorf("IsPostgresFamily(%q) = true, want false", dt)
		}
		if got := SQLFamily(dt); got != "mysql" {
			t.Errorf("SQLFamily(%q) = %q, want mysql", dt, got)
		}
	}

	pgTypes := []string{"postgresql", "kingbase", "highgo", "vastbase", "cockroachdb", "opengauss", "gaussdb", "redshift", "greenplum", "timescaledb"}
	for _, dt := range pgTypes {
		if !IsPostgresFamily(dt) {
			t.Errorf("IsPostgresFamily(%q) = false, want true", dt)
		}
		if IsMySQLFamily(dt) {
			t.Errorf("IsMySQLFamily(%q) = true, want false", dt)
		}
		if got := SQLFamily(dt); got != "postgresql" {
			t.Errorf("SQLFamily(%q) = %q, want postgresql", dt, got)
		}
	}

	standalone := []string{"sqlite", "sqlserver", "oracle", "dameng", "clickhouse", "tdengine"}
	for _, dt := range standalone {
		if got := SQLFamily(dt); got != dt {
			t.Errorf("SQLFamily(%q) = %q, want %q", dt, got, dt)
		}
	}

	if DefaultPort("mariadb") != 3306 {
		t.Errorf("DefaultPort(mariadb) = %d, want 3306", DefaultPort("mariadb"))
	}
	if DefaultPort("tidb") != 4000 || !SupportsTx("tidb") {
		t.Errorf("tidb port/tx mismatch: port=%d tx=%v", DefaultPort("tidb"), SupportsTx("tidb"))
	}
	if DefaultPort("doris") != 9030 || SupportsTx("doris") {
		t.Errorf("doris port/tx mismatch: port=%d tx=%v", DefaultPort("doris"), SupportsTx("doris"))
	}
	if DefaultPort("starrocks") != 9030 || SupportsTx("starrocks") {
		t.Errorf("starrocks port/tx mismatch: port=%d tx=%v", DefaultPort("starrocks"), SupportsTx("starrocks"))
	}
	if !IsRedisFamily("valkey") || !IsNoSQL("valkey") || DefaultPort("valkey") != 6379 || SupportsTx("valkey") {
		t.Errorf("valkey family/port/tx mismatch")
	}
	if !IsMemcached("memcached") || !IsNoSQL("memcached") || DefaultPort("memcached") != 11211 || SupportsTx("memcached") {
		t.Errorf("memcached family/port/tx mismatch")
	}
	if !IsCouchDB("couchdb") || !IsNoSQL("couchdb") || DefaultPort("couchdb") != 5984 || SupportsTx("couchdb") {
		t.Errorf("couchdb family/port/tx mismatch")
	}
	if !IsMeilisearch("meilisearch") || !IsNoSQL("meilisearch") || DefaultPort("meilisearch") != 7700 || SupportsTx("meilisearch") {
		t.Errorf("meilisearch family/port/tx mismatch")
	}
}
