import type { ReactNode } from 'react';

export const metadata = {
  title: 'final + Next.js',
  description: 'final — a WASM web framework written in Blood, served through a Next.js App Router catch-all route',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: 'system-ui, sans-serif', margin: '2rem', lineHeight: 1.5 }}>
        {children}
      </body>
    </html>
  );
}
