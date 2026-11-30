import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { AppCommitProvider, AppOutdatedBanner, UiProvider, } from '@team6083/ui';

import App from './App';
import './i18n';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});


createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <UiProvider locale={"en"}>
        <AppCommitProvider buildCommit={import.meta.env.VITE_COMMIT_SHA}>
          <AppOutdatedBanner />
          <App />
        </AppCommitProvider>
      </UiProvider>
    </QueryClientProvider>
  </StrictMode>,
);
