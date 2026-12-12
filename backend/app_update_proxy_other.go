//go:build !darwin && !windows

package backend

func readOSSystemProxyConfig() systemProxyConfig {
	return systemProxyConfig{}
}
