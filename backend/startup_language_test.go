package backend

import (
	"path/filepath"
	"testing"
)

func TestNormalizeAppLanguage(t *testing.T) {
	cases := map[string]string{
		"":        "zh-CN",
		"zh":      "zh-CN",
		"zh-CN":   "zh-CN",
		"zh_CN":   "zh-CN",
		"en":      "en-US",
		"en-US":   "en-US",
		"en_GB":   "en-US",
		"  EN-us": "en-US",
		"fr-FR":   "zh-CN",
	}
	for input, want := range cases {
		if got := NormalizeAppLanguage(input); got != want {
			t.Errorf("NormalizeAppLanguage(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestStartupLanguageRoundTripAndCallback(t *testing.T) {
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "idblink.db")
	st, err := NewStorage(dbPath)
	if err != nil {
		t.Fatalf("NewStorage: %v", err)
	}
	defer st.Close()

	if got := st.StartupLanguage(); got != "zh-CN" {
		t.Fatalf("fresh StartupLanguage() = %q, want zh-CN", got)
	}

	app := NewApp()
	app.storage = st

	var notified string
	app.SetLanguageChangedCallback(func(lang string) {
		notified = lang
	})

	if err := app.SetMenuLanguage("en-US"); err != nil {
		t.Fatalf("SetMenuLanguage(en-US): %v", err)
	}
	if notified != "en-US" {
		t.Fatalf("callback got %q, want en-US", notified)
	}
	if got := st.StartupLanguage(); got != "en-US" {
		t.Fatalf("persisted StartupLanguage() = %q, want en-US", got)
	}

	// 非法语言值归一化为默认 zh-CN
	if err := app.SetMenuLanguage("unknown"); err != nil {
		t.Fatalf("SetMenuLanguage(unknown): %v", err)
	}
	if notified != "zh-CN" || st.StartupLanguage() != "zh-CN" {
		t.Fatalf("fallback failed: notified=%q persisted=%q", notified, st.StartupLanguage())
	}
}
