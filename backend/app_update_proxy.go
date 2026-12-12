package backend

import (
	"bufio"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// systemProxyConfig 描述从操作系统网络设置读取到的代理配置。
type systemProxyConfig struct {
	HTTPEnabled  bool
	HTTPAddr     string
	HTTPSEnabled bool
	HTTPSAddr    string
	SOCKSEnabled bool
	SOCKSAddr    string
	Bypass       []string
}

// 测试可覆盖钩子：默认读取当前操作系统代理配置。
var updateReadSystemProxy = readOSSystemProxyConfig

// updateProxyFunc 优先遵循环境变量代理（HTTP_PROXY / HTTPS_PROXY / ALL_PROXY / NO_PROXY）；
// 当从桌面入口启动（未继承 shell 环境变量）时，自动回退读取操作系统网络代理设置。
func updateProxyFunc(req *http.Request) (*url.URL, error) {
	if req == nil || req.URL == nil {
		return nil, nil
	}
	if proxyURL, handled := envProxyURLFor(req.URL); handled {
		return proxyURL, nil
	}
	cfg := updateReadSystemProxy()
	return cfg.proxyURLFor(req.URL), nil
}

func firstNonEmptyEnv(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func envProxyURLFor(u *url.URL) (*url.URL, bool) {
	if u == nil {
		return nil, false
	}
	noProxy := firstNonEmptyEnv("NO_PROXY", "no_proxy")
	if noProxy != "" {
		var patterns []string
		for _, item := range strings.Split(noProxy, ",") {
			if p := strings.TrimSpace(item); p != "" {
				patterns = append(patterns, p)
			}
		}
		if host := u.Hostname(); host != "" && matchesNoProxy(host, patterns) {
			return nil, true
		}
	}

	var raw string
	switch strings.ToLower(u.Scheme) {
	case "https":
		raw = firstNonEmptyEnv("HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy")
	default:
		raw = firstNonEmptyEnv("HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy")
	}
	if raw == "" {
		return nil, false
	}
	if parsed := parseProxyAddr("http", raw); parsed != nil {
		return parsed, true
	}
	return nil, false
}

// matchesNoProxy 按标准 NO_PROXY 语义匹配（如 "github.com" 同时命中 "github.com" 与 "api.github.com"）。
func matchesNoProxy(host string, patterns []string) bool {
	if matchesProxyBypass(host, patterns) {
		return true
	}
	h := strings.ToLower(strings.TrimSpace(host))
	for _, raw := range patterns {
		p := strings.ToLower(strings.TrimSpace(raw))
		if p == "" || strings.ContainsAny(p, "*/") {
			continue
		}
		if hostOnly, _, err := net.SplitHostPort(p); err == nil {
			p = hostOnly
		}
		p = strings.TrimPrefix(p, ".")
		if p != "" && (h == p || strings.HasSuffix(h, "."+p)) {
			return true
		}
	}
	return false
}

func (c systemProxyConfig) proxyURLFor(u *url.URL) *url.URL {
	if u == nil {
		return nil
	}
	if host := u.Hostname(); host != "" && matchesProxyBypass(host, c.Bypass) {
		return nil
	}

	scheme := strings.ToLower(u.Scheme)
	switch scheme {
	case "https":
		if c.HTTPSEnabled && c.HTTPSAddr != "" {
			if p := parseProxyAddr("http", c.HTTPSAddr); p != nil {
				return p
			}
		}
		if c.SOCKSEnabled && c.SOCKSAddr != "" {
			if p := parseProxyAddr("socks5", c.SOCKSAddr); p != nil {
				return p
			}
		}
		if c.HTTPEnabled && c.HTTPAddr != "" {
			return parseProxyAddr("http", c.HTTPAddr)
		}
	default:
		if c.HTTPEnabled && c.HTTPAddr != "" {
			if p := parseProxyAddr("http", c.HTTPAddr); p != nil {
				return p
			}
		}
		if c.SOCKSEnabled && c.SOCKSAddr != "" {
			return parseProxyAddr("socks5", c.SOCKSAddr)
		}
	}
	return nil
}

func parseProxyAddr(defaultScheme string, raw string) *url.URL {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil
	}
	if !strings.Contains(s, "://") {
		s = defaultScheme + "://" + s
	}
	parsed, err := url.Parse(s)
	if err != nil || parsed.Host == "" {
		return nil
	}
	return parsed
}

func joinProxyHostPort(host string, port string) string {
	h := strings.TrimSpace(host)
	p := strings.TrimSpace(port)
	if h == "" {
		return ""
	}
	if strings.Contains(h, "://") {
		return h
	}
	if p == "" {
		return ""
	}
	portNum, err := strconv.Atoi(p)
	if err != nil || portNum <= 0 || portNum > 65535 {
		return ""
	}
	return net.JoinHostPort(h, p)
}

// parseScutilProxyOutput 解析 macOS `scutil --proxy` 输出。
func parseScutilProxyOutput(output string) systemProxyConfig {
	var cfg systemProxyConfig
	var httpHost, httpPort string
	var httpsHost, httpsPort string
	var socksHost, socksPort string

	inExceptions := false
	scanner := bufio.NewScanner(strings.NewReader(output))
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		if inExceptions {
			if line == "}" {
				inExceptions = false
				continue
			}
			if _, val, ok := strings.Cut(line, " : "); ok {
				if v := strings.TrimSpace(val); v != "" {
					cfg.Bypass = append(cfg.Bypass, v)
				}
			}
			continue
		}

		if strings.HasPrefix(line, "ExceptionsList") && strings.Contains(line, "{") {
			if !strings.Contains(line, "}") {
				inExceptions = true
			}
			continue
		}

		key, val, ok := strings.Cut(line, " : ")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		val = strings.TrimSpace(val)

		switch key {
		case "HTTPEnable":
			cfg.HTTPEnabled = val == "1"
		case "HTTPProxy":
			httpHost = val
		case "HTTPPort":
			httpPort = val
		case "HTTPSEnable":
			cfg.HTTPSEnabled = val == "1"
		case "HTTPSProxy":
			httpsHost = val
		case "HTTPSPort":
			httpsPort = val
		case "SOCKSEnable":
			cfg.SOCKSEnabled = val == "1"
		case "SOCKSProxy":
			socksHost = val
		case "SOCKSPort":
			socksPort = val
		}
	}

	cfg.HTTPAddr = joinProxyHostPort(httpHost, httpPort)
	cfg.HTTPSAddr = joinProxyHostPort(httpsHost, httpsPort)
	cfg.SOCKSAddr = joinProxyHostPort(socksHost, socksPort)
	return cfg
}

// parseWindowsProxyConfig 解析 Windows Internet Settings 注册表代理项。
func parseWindowsProxyConfig(enabled bool, server string, override string) systemProxyConfig {
	if !enabled {
		return systemProxyConfig{}
	}
	trimmedServer := strings.TrimSpace(server)
	if trimmedServer == "" {
		return systemProxyConfig{}
	}

	var cfg systemProxyConfig
	for _, entry := range strings.FieldsFunc(override, func(r rune) bool {
		return r == ';' || r == ','
	}) {
		if v := strings.TrimSpace(entry); v != "" {
			cfg.Bypass = append(cfg.Bypass, v)
		}
	}

	if strings.Contains(trimmedServer, "=") {
		for _, part := range strings.Split(trimmedServer, ";") {
			k, v, ok := strings.Cut(part, "=")
			if !ok {
				continue
			}
			k = strings.ToLower(strings.TrimSpace(k))
			v = strings.TrimSpace(v)
			if v == "" {
				continue
			}
			switch k {
			case "http":
				cfg.HTTPEnabled = true
				cfg.HTTPAddr = v
			case "https":
				cfg.HTTPSEnabled = true
				cfg.HTTPSAddr = v
			case "socks", "socks5", "socks4":
				cfg.SOCKSEnabled = true
				cfg.SOCKSAddr = v
			}
		}
		return cfg
	}

	if strings.HasPrefix(strings.ToLower(trimmedServer), "socks") {
		cfg.SOCKSEnabled = true
		cfg.SOCKSAddr = trimmedServer
		return cfg
	}
	cfg.HTTPEnabled = true
	cfg.HTTPAddr = trimmedServer
	cfg.HTTPSEnabled = true
	cfg.HTTPSAddr = trimmedServer
	return cfg
}

func matchesProxyBypass(host string, patterns []string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	if h == "" {
		return false
	}
	ip := net.ParseIP(h)
	for _, raw := range patterns {
		p := strings.ToLower(strings.TrimSpace(raw))
		if p == "" {
			continue
		}
		if p == "*" {
			return true
		}
		if p == "<local>" {
			if !strings.Contains(h, ".") {
				return true
			}
			continue
		}
		if strings.Contains(p, "/") {
			if ip != nil {
				if ipNet := parseFlexibleCIDR(p); ipNet != nil && ipNet.Contains(ip) {
					return true
				}
			}
			continue
		}
		if strings.HasPrefix(p, "*.") {
			suffix := p[1:] // ".example.com"
			if strings.HasSuffix(h, suffix) {
				return true
			}
			continue
		}
		if strings.HasPrefix(p, ".") {
			if strings.HasSuffix(h, p) {
				return true
			}
			continue
		}
		if strings.Contains(p, "*") {
			if matchSimpleWildcard(p, h) {
				return true
			}
			continue
		}
		if h == p {
			return true
		}
	}
	return false
}

// parseFlexibleCIDR 兼容标准 CIDR 与 macOS `scutil --proxy` 的简写形式（如 169.254/16、10/8）。
func parseFlexibleCIDR(s string) *net.IPNet {
	if _, ipNet, err := net.ParseCIDR(s); err == nil {
		return ipNet
	}
	addr, mask, ok := strings.Cut(s, "/")
	if !ok || strings.Contains(addr, ":") {
		return nil
	}
	octets := strings.Split(addr, ".")
	if len(octets) == 0 || len(octets) >= 4 {
		return nil
	}
	for len(octets) < 4 {
		octets = append(octets, "0")
	}
	_, ipNet, err := net.ParseCIDR(strings.Join(octets, ".") + "/" + mask)
	if err != nil {
		return nil
	}
	return ipNet
}

func matchSimpleWildcard(pattern string, value string) bool {
	parts := strings.Split(pattern, "*")
	if len(parts) == 1 {
		return pattern == value
	}
	if !strings.HasPrefix(value, parts[0]) {
		return false
	}
	rest := value[len(parts[0]):]
	last := parts[len(parts)-1]
	if !strings.HasSuffix(rest, last) {
		return false
	}
	rest = rest[:len(rest)-len(last)]
	for _, mid := range parts[1 : len(parts)-1] {
		if mid == "" {
			continue
		}
		idx := strings.Index(rest, mid)
		if idx < 0 {
			return false
		}
		rest = rest[idx+len(mid):]
	}
	return true
}
