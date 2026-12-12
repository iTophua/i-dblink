//go:build windows

package backend

import "golang.org/x/sys/windows/registry"

func readOSSystemProxyConfig() systemProxyConfig {
	k, err := registry.OpenKey(
		registry.CURRENT_USER,
		`Software\Microsoft\Windows\CurrentVersion\Internet Settings`,
		registry.QUERY_VALUE,
	)
	if err != nil {
		return systemProxyConfig{}
	}
	defer k.Close()

	enabled, _, err := k.GetIntegerValue("ProxyEnable")
	if err != nil || enabled == 0 {
		return systemProxyConfig{}
	}
	server, _, err := k.GetStringValue("ProxyServer")
	if err != nil {
		return systemProxyConfig{}
	}
	override, _, _ := k.GetStringValue("ProxyOverride")
	return parseWindowsProxyConfig(true, server, override)
}
