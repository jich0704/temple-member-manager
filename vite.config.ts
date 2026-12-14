import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss(), {
    name: 'temple-project',
    apply: 'build',
    generateBundle() {
      const projectId = loadEnv(mode, process.cwd()).VITE_FIREBASE_PROJECT_ID || '';
      if (!projectId) this.warn('Firebase 프로젝트 ID가 비어 있습니다. 이 빌드에서는 운영 사찰 계정으로 로그인할 수 없습니다.');
      this.emitFile({ type: 'asset', fileName: 'temple-project.json', source: JSON.stringify(projectId) });
    },
  }],
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      external: ['electron', 'electron-store'],
    },
  },
}));
