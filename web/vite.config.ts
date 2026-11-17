/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // 서버는 127.0.0.1(IPv4)에서만 받는다. 'localhost'는 윈도우 등에서 IPv6(::1)로 먼저 풀려 연결이 거부될 수 있다.
      '/api': 'http://127.0.0.1:8080',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    globals: false,
  },
})
