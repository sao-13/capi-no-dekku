import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Analytics } from '@vercel/analytics/react';
import { beforeSendAnalytics } from './lib/analytics';
import { Layout } from './components/Layout';
import { FocusLayout } from './components/FocusLayout';
import { Today } from './pages/Today';
import { Decks } from './pages/Decks';
import { DeckDetail } from './pages/DeckDetail';
import { Study } from './pages/Study';
import { NotFound } from './pages/NotFound';
import { PwaUpdates } from './components/PwaUpdates';
import { CapiRain } from './components/CapiRain';
import { useRouteTitle } from './lib/useRouteTitle';

// Pages a first visit doesn't need download when first opened (the service worker still precaches them).
const Quiz = lazy(() => import('./pages/Quiz').then((m) => ({ default: m.Quiz })));
const Progress = lazy(() => import('./pages/Progress').then((m) => ({ default: m.Progress })));
const Studio = lazy(() => import('./pages/Studio').then((m) => ({ default: m.Studio })));
const Friends = lazy(() => import('./pages/Friends').then((m) => ({ default: m.Friends })));
const SharedDeck = lazy(() => import('./pages/SharedDeck').then((m) => ({ default: m.SharedDeck })));
const JoinCircle = lazy(() => import('./pages/JoinCircle').then((m) => ({ default: m.JoinCircle })));
const Customize = lazy(() => import('./pages/Customize').then((m) => ({ default: m.Customize })));
const Privacy = lazy(() => import('./pages/Privacy').then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import('./pages/Terms').then((m) => ({ default: m.Terms })));

const Welcome = lazy(() => import('./pages/Welcome').then((m) => ({ default: m.Welcome })));

function RouteTitle() {
  useRouteTitle();
  return null;
}

export function App() {
  return (
    <BrowserRouter>
      <PwaUpdates />
      {/* Set by hand: in a Vite app the auto mode can't tell dev from production. */}
      <Analytics mode={import.meta.env.PROD ? 'production' : 'development'} debug={false} beforeSend={beforeSendAnalytics} />
      <RouteTitle />
      <CapiRain />
      <Routes>
        <Route
          path="welcome"
          element={
            <Suspense fallback={null}>
              <Welcome />
            </Suspense>
          }
        />
        <Route element={<Layout />}>
          <Route index element={<Today />} />
          <Route path="decks" element={<Decks />} />
          <Route path="decks/:deckId" element={<DeckDetail />} />
          <Route path="progress" element={<Progress />} />
          <Route path="studio" element={<Studio />} />
          <Route path="import" element={<Navigate to="/studio" replace />} />
          <Route path="friends" element={<Friends />} />
          <Route path="share/:token" element={<SharedDeck />} />
          <Route path="join/:token" element={<JoinCircle />} />
          <Route path="customize" element={<Customize />} />
          <Route path="privacy" element={<Privacy />} />
          <Route path="terms" element={<Terms />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route element={<FocusLayout />}>
          <Route path="decks/:deckId/study" element={<Study />} />
          <Route path="study" element={<Study />} />
          <Route path="decks/:deckId/quiz" element={<Quiz />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
