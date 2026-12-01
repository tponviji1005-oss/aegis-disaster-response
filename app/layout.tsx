import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AEGIS — Agentic disaster assessment and response',
  description:
    'Georeferences UAV detections, assesses damage and accessibility, ranks sectors by risk and recommends where to send emergency resources.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {/* First stop for keyboard users, before the masthead. */}
        <a className="skip-link" href="#main">
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
