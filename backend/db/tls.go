package db

import (
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"os"
)

// buildTLSConfig 根据连接 SSL 参数构建标准 tls.Config（供 Redis / MongoDB / HTTP 协议驱动复用）。
func buildTLSConfig(ssl SSLArgs) (*tls.Config, error) {
	if !ssl.Enabled {
		return nil, nil
	}
	tlsConfig := &tls.Config{
		InsecureSkipVerify: ssl.SkipVerify,
	}
	if ssl.CAPath != "" {
		caCert, err := os.ReadFile(ssl.CAPath)
		if err != nil {
			return nil, fmt.Errorf("failed to read CA certificate: %w", err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(caCert) {
			return nil, fmt.Errorf("failed to parse CA certificate")
		}
		tlsConfig.RootCAs = pool
	}
	if ssl.CertPath != "" && ssl.KeyPath != "" {
		cert, err := tls.LoadX509KeyPair(ssl.CertPath, ssl.KeyPath)
		if err != nil {
			return nil, fmt.Errorf("failed to load client certificate: %w", err)
		}
		tlsConfig.Certificates = []tls.Certificate{cert}
	}
	return tlsConfig, nil
}
