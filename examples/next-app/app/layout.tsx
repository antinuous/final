import type { ReactNode } from 'react';

export const metadata = {
  title: 'blood-web + Next.js',
  description: 'Blood web framework compiled to WASM, served through a Next.js App Router catch-all route',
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
