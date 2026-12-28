// Package sshtest 提供测试用的进程内 SSH 服务器：接受任意账号登录，direct-tcpip 通道
// 怎么应答交给调用方决定，用来模拟 sshd 对端口转发的各种回应（放行、目标不可达、
// 禁止转发、不回应）。backend/api 与 backend 的隧道测试共用
package sshtest

import (
	"crypto/ed25519"
	"crypto/rand"
	"io"
	"net"
	"testing"

	"golang.org/x/crypto/ssh"
)

// Start 起一个进程内 SSH 服务器并返回监听地址，用例结束时自动关闭
func Start(t testing.TB, onOpen func(ssh.NewChannel)) string {
	t.Helper()

	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate host key: %v", err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatalf("create signer: %v", err)
	}
	config := &ssh.ServerConfig{NoClientAuth: true}
	config.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })

	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				sconn, chans, reqs, err := ssh.NewServerConn(conn, config)
				if err != nil {
					_ = conn.Close()
					return
				}
				defer sconn.Close()
				go ssh.DiscardRequests(reqs)
				for newChan := range chans {
					go onOpen(newChan)
				}
			}(conn)
		}
	}()
	return ln.Addr().String()
}

// Forward 是 sshd 放行端口转发时的行为：把通道接到 target 上双向转发，任一方向断开即关闭。
// 连不上 target 时按 sshd 的说法拒绝通道
func Forward(newChan ssh.NewChannel, target string) {
	upstream, err := net.Dial("tcp", target)
	if err != nil {
		_ = newChan.Reject(ssh.ConnectionFailed, "connect failed: Connection refused")
		return
	}
	ch, reqs, err := newChan.Accept()
	if err != nil {
		_ = upstream.Close()
		return
	}
	defer ch.Close()
	defer upstream.Close()
	go ssh.DiscardRequests(reqs)
	done := make(chan struct{}, 2)
	go func() {
		_, _ = io.Copy(upstream, ch)
		done <- struct{}{}
	}()
	go func() {
		_, _ = io.Copy(ch, upstream)
		done <- struct{}{}
	}()
	<-done
}
