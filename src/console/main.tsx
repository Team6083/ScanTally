import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';

import { AppCommitProvider, AppOutdatedBanner, UiProvider, } from '@team6083/ui';

import App from './App';
import './i18n';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

/** Keeps @team6083/ui's own strings (Search, Filter, …) in the console's current language. */
function LocalizedUiProvider({ children }: { children: ReactNode }) {
  const { i18n } = useTranslation();
  return <UiProvider locale={i18n.language}>{children}</UiProvider>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <LocalizedUiProvider>
        <AppCommitProvider buildCommit={import.meta.env.VITE_COMMIT_SHA}>
          <AppOutdatedBanner />
          <App />
        </AppCommitProvider>
      </LocalizedUiProvider>
    </QueryClientProvider>
  </StrictMode>,
);
