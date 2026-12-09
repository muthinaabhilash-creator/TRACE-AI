import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Cloud Run Production Readiness Configuration', () => {
  it('configures package.json build and production start scripts for Cloud Run', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'),
    ) as { scripts?: Record<string, string> };

    expect(pkg.scripts?.build).toBe('vite build');
    expect(pkg.scripts?.start).toBe('node server.ts');
    expect(pkg.scripts?.dev).toBe('tsx server.ts');
    expect(pkg.scripts?.lint).toBe('tsc --noEmit');
  });

  it('hardens Dockerfile for non-root execution, PORT=8080, and lockfile-safe installs', () => {
    const dockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('FROM node:22-alpine');
    expect(dockerfile).toContain('ENV NODE_ENV=production');
    expect(dockerfile).toContain('ENV PORT=8080');
    expect(dockerfile).toContain('EXPOSE 8080');
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).toContain('npm run build');
    expect(dockerfile).toContain('firebase-applet-config.json');
    expect(dockerfile).toContain('CMD ["node", "server.ts"]');
    // Must not unconditionally fail when package-lock.json is absent
    expect(dockerfile).toContain('if [ -f package-lock.json ]');
  });

  it('binds Express server to 0.0.0.0 using process.env.PORT and uses Express 4 SPA fallback', () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    expect(serverSrc).toContain("const host = '0.0.0.0'");
    expect(serverSrc).toContain('Number(process.env.PORT) || 3000');
    expect(serverSrc).toContain("app.get('*',");
    expect(serverSrc).not.toContain("'/{*splat}'");
    expect(serverSrc).toContain("process.on('SIGTERM'");
  });
});
