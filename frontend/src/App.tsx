import React, { Suspense, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { CinematicIntro } from './components/cinematic/CinematicIntro';
import { Header } from './components/home/Header';
import { HeroVideo } from './components/home/HeroVideo';
import { StrengthAndNotices } from './components/home/StrengthAndNotices';
import { QuoteBanner } from './components/home/QuoteBanner';
import { AboutSection } from './components/home/AboutSection';
import { UnitIntroduction } from './components/home/UnitIntroduction';


import { UpcomingEvents } from './components/home/UpcomingEvents';
import { Achievements } from './components/home/Achievements';
import { GallerySection } from './components/home/GallerySection';
import { JoinNCC } from './components/home/JoinNCC';
import { ContactSection } from './components/home/ContactSection';
import { Footer } from './components/home/Footer';
import { MeetOurSeniors } from './components/home/MeetOurSeniors';
import { HelpButton } from './components/common/HelpButton';
import { isPublicPreviewMode } from './utils/api';
import { getAuthPageFromPath, getPathForAuthPage, type AuthPage } from './utils/authRoute.mjs';

const LoginModal = React.lazy(() => import('./components/auth/LoginModal').then((module) => ({ default: module.LoginModal })));
const RegisterModal = React.lazy(() => import('./components/auth/RegisterModal').then((module) => ({ default: module.RegisterModal })));
const RoleShellView = React.lazy(() => import('./components/shells/RoleShellView').then((module) => ({ default: module.RoleShellView })));
const DigitalIdVerification = React.lazy(() => import('./components/digitalId/DigitalIdView').then((module) => ({ default: module.DigitalIdVerification })));

interface AuthChunkBoundaryProps {
  children: React.ReactNode;
  onClose: () => void;
}

class AuthChunkBoundary extends React.Component<AuthChunkBoundaryProps, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div role="alertdialog" aria-labelledby="auth-load-error-title" style={{ position: 'fixed', zIndex: 20000, inset: 0, display: 'grid', placeContent: 'center', padding: '1.5rem', background: 'rgba(7, 24, 45, 0.82)' }}>
          <section style={{ maxWidth: '32rem', padding: '1.5rem', borderRadius: '0.75rem', background: '#fff', color: '#10243e', boxShadow: '0 20px 60px rgba(0,0,0,.3)' }}>
            <h2 id="auth-load-error-title">This page could not be loaded</h2>
            <p>The login or registration files did not load. Check your connection, then reload this page.</p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
              <button type="button" onClick={() => window.location.reload()}>Reload page</button>
              <button type="button" onClick={this.props.onClose}>Return to home</button>
            </div>
          </section>
        </div>
      );
    }

    return this.props.children;
  }
}

const RouteLoadingFallback: React.FC = () => (
  <div role="status" aria-live="polite" className="app-route-loading">
    Loading NCC portal…
  </div>
);

const AppContent: React.FC = () => {
  const { user } = useAuth();
  const previewMode = isPublicPreviewMode();
  const [authPage, setAuthPage] = useState<AuthPage | null>(() => getAuthPageFromPath(window.location.pathname));
  const loginModalOpen = authPage === 'login';
  const registerModalOpen = authPage === 'register';
  const [activeShellRole, setActiveShellRole] = useState<string | null>(null);

  const openAuthPage = (page: 'login' | 'register') => {
    window.history.pushState(null, '', getPathForAuthPage(page));
    setAuthPage(page);
  };

  const closeAuthPage = () => {
    if (authPage) window.history.pushState(null, '', '/');
    setAuthPage(null);
  };

  useEffect(() => {
    const syncAuthRoute = () => setAuthPage(getAuthPageFromPath(window.location.pathname));
    window.addEventListener('popstate', syncAuthRoute);
    return () => window.removeEventListener('popstate', syncAuthRoute);
  }, []);

  const handleSelectShell = (role: string) => {
    if (previewMode) return;
    if (user && user.role === role) setActiveShellRole(role);
    else {
      setActiveShellRole(null);
      openAuthPage('login');
    }
  };

  const handleBackToHome = () => {
    setActiveShellRole(null);
  };

  const currentRole = activeShellRole || (user ? user.role : null);
  if (window.location.pathname.startsWith('/verify-id/')) {
    if (previewMode) {
      return <main className="public-preview-blocked" role="status">Digital ID verification is unavailable in this public preview.</main>;
    }
    return <Suspense fallback={<RouteLoadingFallback />}><DigitalIdVerification /></Suspense>;
  }

  return (
    <div className="app-root">
      {previewMode && (
        <div role="status" aria-live="polite" style={{ padding: '0.7rem 1rem', textAlign: 'center', color: '#16324f', background: '#fff3cd', borderBottom: '1px solid #e6cc7a', fontWeight: 700 }}>
          Public preview — portal login, registration, inquiries, attendance, and administrative actions are disabled.
        </div>
      )}
      <a className="skip-link" href={currentRole ? '#role-main-content' : '#main-content'}>
        Skip to main content
      </a>
      {/* 1. Cinematic Entrance with Deep Navy Theatre Curtains */}
      <CinematicIntro />

      {/* If a Role Shell Preview or authenticated session is active, display it */}
      {currentRole ? (
        <Suspense fallback={<RouteLoadingFallback />}>
          <RoleShellView role={currentRole} onBackToHome={handleBackToHome} />
        </Suspense>
      ) : (
        /* Otherwise, display the Institutional Homepage */
        <>
          <Header
            onOpenLogin={() => openAuthPage('login')}
            onOpenRegister={() => openAuthPage('register')}
            onSelectShell={handleSelectShell}
            previewMode={previewMode}
          />

          <main id="main-content" tabIndex={-1}>
            {/* Cinematic Hero matching reference */}
            <HeroVideo
              onOpenLogin={() => openAuthPage('login')}
              onOpenRegister={() => openAuthPage('register')}
            />

            {/* Two-Column Our Strength (Real DB) + Latest Notices (Real DB) matching reference */}
            <StrengthAndNotices />

            {/* Inspiring Military Quote Banner with Onward to Glory & Tricolor matching reference */}
            <QuoteBanner />

            {/* Institutional Foundation */}
            <AboutSection />

            <MeetOurSeniors />

            {/* AIT Pune NCC Unit Detachment & Affiliation */}
            <UnitIntroduction />

            {/* Institutional Principles, Mission & Ethos */}


            {/* Training Curriculum & Regimental Drills */}


            {/* Upcoming Activities & Camps (Real DB) */}
            <UpcomingEvents />

            {/* Public Verified Cadet Achievements (Real DB) */}
            <Achievements />

            {/* Authorized Regimental Media Gallery */}
            <GallerySection />

            {/* Ready to Join NCC Enrollment CTA */}
            <JoinNCC
              onOpenRegister={() => openAuthPage('register')}
              onOpenLogin={() => openAuthPage('login')}
              previewMode={previewMode}
            />

            {/* Unit Liaison & Contact */}
            <ContactSection onOpenLogin={() => openAuthPage('login')} previewMode={previewMode} />
          </main>

          {/* Deep Navy Institutional Footer matching reference */}
          <Footer />
        </>
      )}

      {/* Modals */}
      {loginModalOpen && (
        <AuthChunkBoundary key="login" onClose={closeAuthPage}>
          <Suspense fallback={<RouteLoadingFallback />}>
            <LoginModal
              isOpen
              onClose={closeAuthPage}
              onLoginSuccess={(role) => { setActiveShellRole(role); closeAuthPage(); }}
            />
          </Suspense>
        </AuthChunkBoundary>
      )}

      {registerModalOpen && (
        <AuthChunkBoundary key="register" onClose={closeAuthPage}>
          <Suspense fallback={<RouteLoadingFallback />}>
            <RegisterModal isOpen onClose={closeAuthPage} />
          </Suspense>
        </AuthChunkBoundary>
      )}

      {!previewMode && <HelpButton />}
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
};
