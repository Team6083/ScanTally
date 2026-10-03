import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Provider } from './components/ui/provider';
import AppShell from './components/AppShell';
import RequireAuth from './routes/RequireAuth';
import JobsListPage from './routes/JobsListPage';
import JobDetailLayout from './routes/JobDetailLayout';
import QrTab from './routes/job/QrTab';
import SummaryTab from './routes/job/SummaryTab';
import EventsTab from './routes/job/EventsTab';
import DevicesTab from './routes/job/DevicesTab';
import StatusTab from './routes/job/StatusTab';
import CorrectionsTab from './routes/job/CorrectionsTab';
import MappingsPage from './routes/MappingsPage';
import SkusPage from './routes/SkusPage';
import JobMappingsTab from './routes/job/JobMappingsTab';
import SettingsPage from './routes/SettingsPage';
import NoAccessPage from './routes/NoAccessPage';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

export default function App() {
  return (
    <Provider>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter basename="/app">
          <Routes>
            <Route path="/no-access" element={<NoAccessPage />} />
            <Route element={<RequireAuth />}>
              <Route element={<AppShell />}>
                <Route index element={<Navigate to="/jobs" replace />} />
                <Route path="jobs" element={<JobsListPage />} />
                <Route path="jobs/:id" element={<JobDetailLayout />}>
                  <Route index element={<Navigate to="qr" replace />} />
                  <Route path="qr" element={<QrTab />} />
                  <Route path="summary" element={<SummaryTab />} />
                  <Route path="mappings" element={<JobMappingsTab />} />
                  <Route path="events" element={<EventsTab />} />
                  <Route path="devices" element={<DevicesTab />} />
                  <Route path="status" element={<StatusTab />} />
                  <Route path="corrections" element={<CorrectionsTab />} />
                </Route>
                <Route path="mappings" element={<MappingsPage />} />
                <Route path="skus" element={<SkusPage />} />
                <Route path="settings" element={<SettingsPage />} />
              </Route>
            </Route>
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </Provider>
  );
}
