import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import { Provider } from '@/components/provider';
import './global.css';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: {
    default: 'FluffyBot Docs',
    template: '%s · FluffyBot Docs',
  },
  description: 'Install, configure, and extend FluffyBot, a chat app for AI bots that each have a computer of their own.',
  openGraph: {
    title: 'FluffyBot Docs',
    description: 'Your agent, with its own computer.',
    type: 'website',
  },
  icons: {
    icon: '/app-icon.svg',
    apple: '/app-icon.svg',
  },
};

export default function Layout({ children }: LayoutProps<'/'>) {
  return (
    <html lang="en" className={inter.className} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <Provider>{children}</Provider>
      </body>
    </html>
  );
}
