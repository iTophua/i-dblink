package backend

import (
	"reflect"
	"testing"
)

func TestLevenshtein(t *testing.T) {
	cases := []struct{ a, b string }{
		{"", "abc"}, {"abc", ""}, {"abc", "abc"}, {"kitten", "sitting"},
		{"usres", "users"}, {"用户", "用户表"}, {"flaw", "lawn"},
	}
	want := []int{3, 3, 0, 3, 2, 1, 2}
	for i, c := range cases {
		if got := levenshtein(c.a, c.b); got != want[i] {
			t.Errorf("levenshtein(%q, %q) = %d, want %d", c.a, c.b, got, want[i])
		}
	}
}

func TestSimilarTableNames(t *testing.T) {
	all := []string{
		"orders", "USERS", "user_profiles", "audit_log", "user", "order_items",
		"public.user_roles", "products", "usr", "x",
	}

	// 表名写错一个字母（usres → users）：长度一样的排最前；不相干的表不进候选；
	// 和目标一字不差的那张表也不算
	got := similarTableNames("usres", append([]string{"usres"}, all...))
	if len(got) == 0 || got[0] != "USERS" {
		t.Fatalf("closest name should rank first, got %v", got)
	}
	for _, name := range got {
		switch name {
		case "usres", "x", "products", "audit_log", "user_profiles", "public.user_roles", "orders", "order_items":
			t.Errorf("%q should not be a candidate for \"usres\": %v", name, got)
		}
	}
	if len(got) > 8 {
		t.Errorf("at most 8 candidates, got %d: %v", len(got), got)
	}

	// 候选带 schema 前缀：比较时只看表名，输出时保留前缀
	if got := similarTableNames("user_rols", []string{"public.user_roles", "products"}); !reflect.DeepEqual(got, []string{"public.user_roles"}) {
		t.Errorf("schema-qualified candidate should keep its prefix, got %v", got)
	}

	// 只是大小写不同：最接近的候选（PG 的表名分大小写）；前缀相同的排在后面
	if got := similarTableNames("Users", []string{"user_profiles", "USERS"}); !reflect.DeepEqual(got, []string{"USERS", "user_profiles"}) {
		t.Errorf("case-only difference should rank first, got %v", got)
	}
	// 名字里一字不差的那张表不算（DDL 取不到另有原因）
	if got := similarTableNames("users", []string{"users", "Users", "orders"}); !reflect.DeepEqual(got, []string{"Users"}) {
		t.Errorf("identical name should be skipped, got %v", got)
	}

	// 太短的名字几乎被所有表包含，不产生候选；没有相近的表、空输入都返回空
	for _, target := range []string{"u", "zzzzzzz", ""} {
		if got := similarTableNames(target, all); len(got) != 0 {
			t.Errorf("similarTableNames(%q) = %v, want none", target, got)
		}
	}
	if got := similarTableNames("users", nil); len(got) != 0 {
		t.Errorf("nil names should give none, got %v", got)
	}

	// 排序稳定：同分时按名字（不分大小写）字典序
	got = similarTableNames("user_x", []string{"user_B", "user_a", "user_c"})
	if !reflect.DeepEqual(got, []string{"user_a", "user_B", "user_c"}) {
		t.Errorf("ties should be ordered by name, got %v", got)
	}
}
