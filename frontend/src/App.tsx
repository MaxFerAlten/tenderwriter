import { Suspense, useEffect, useState } from 'react';
import { Routes, Route, NavLink, useLocation, Navigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
    Activity,
    BarChart3,
    Code,
    FileText,
    GitBranch,
    Layers,
    LayoutDashboard,
    Library,
    LogOut,
    Network,
    Play,
    Search,
    Server,
    Settings,
    Shield,
    Sparkles,
    Sliders,
    PawPrint,
    Brain,
    ListChecks,
} from 'lucide-react';
import { useAuth } from './contexts/AuthContext';
import { BuddyPanel } from './components/buddy';
import type { Buddy } from './components/buddy/types';
import {
    ComponentsPage,
    ContentLibraryPage,
    DashboardPage,
    EnrichGraphfyPage,
    DevelopmentsPage,
    ForgotPasswordPage,
    LoginPage,
    MarkovStateProcessPage,
    ObservabilityKpiPage,
    preloadLikelyRoutes,
    preloadRoute,
    ProposalEditorPage,
    RegisterPage,
    SearchPage,
    SettingsPage,
    SystemMonitorPage,
    TaskManagerPage,
    TenderChatPage,
    TenderPermissionsPage,
    OperationalWorkspacePage,
    DataExplorerPage,
    IngestionMonitorPage,
    LlmSettingPage,
    PlanningCoveragePage,
    TenderIntelligencePage,
} from './router/lazyRoutes';

const navItems = [
    { path: '/', label: 'Dashboard', icon: LayoutDashboard },
    { path: '/proposals', label: 'Proposals', icon: FileText },
    { path: '/library', label: 'Content Library', icon: Library },
    { path: '/search', label: 'AI Search', icon: Search },
    { path: '/intelligence', label: 'Tender Intelligence', icon: Brain },
    { path: '/llmsetting', label: 'LLM Tuner', icon: Sliders, adminOnly: true },
    { path: '/planningcoverage', label: 'Planning Coverage', icon: ListChecks, adminOnly: true },
    { path: '/ingestion', label: 'Ingestion Monitor', icon: Activity },
    { path: '/enrich-graphfy', label: 'Graphfy Enrich', icon: Network, adminOnly: true },
    { path: '/tasks', label: 'Task Manager', icon: Play },
    { path: '/tender-access', label: 'Tender Access', icon: Shield, adminOnly: true },
    { path: '/observability-kpi', label: 'Observability KPI', icon: BarChart3, adminOnly: true },
    { path: '/markov-state-process', label: 'Markov State Process', icon: GitBranch, adminOnly: true },
    { path: '/data-explorer', label: 'Data Explorer', icon: Layers, adminOnly: true },
    { path: '/components', label: 'Components', icon: Server, adminOnly: true },
    { path: '/settings', label: 'Settings', icon: Settings, adminOnly: true },
    { path: '/monitor', label: 'System Monitor', icon: Activity, adminOnly: true },
    { path: '/developments', label: 'Developments', icon: Code, adminOnly: true },
];

function FullscreenLoader({ message }: { message: string }) {
    return (
        <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>
            {message}
        </div>
    );
}

function RouteLoader() {
    return (
        <div className="card" style={{ minHeight: '220px', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>
            Loading page...
        </div>
    );
}

function App() {
    const location = useLocation();
    const { user, isLoading, logout } = useAuth();
    const isPublicAuthRoute = ['/login', '/register', '/forgot-password'].includes(location.pathname);
    const [buddyPanelOpen, setBuddyPanelOpen] = useState(false);
    const [currentBuddy, setCurrentBuddy] = useState<Buddy | null>(null);

    useEffect(() => {
        if (!user) {
            return undefined;
        }

        const timer = window.setTimeout(() => {
            void preloadLikelyRoutes(user.role);
        }, 900);

        return () => window.clearTimeout(timer);
    }, [user]);

    useEffect(() => {
        if (user) {
            const mockBuddy: Buddy = {
                id: "1",
                name: "Clawdia",
                species: "cat",
                rarity: "rare",
                stats: { xp: 150, level: 2, happiness: 85, energy: 90 },
                mood: "happy",
                accessory: null,
            };
            setCurrentBuddy(mockBuddy);
        }
    }, [user]);

    const warmRoute = (path: string) => {
        void preloadRoute(path);
    };

    if (isLoading) {
        return <FullscreenLoader message="Loading..." />;
    }

    if (!user || isPublicAuthRoute) {
        return (
            <AnimatePresence mode="wait">
                <Suspense fallback={<FullscreenLoader message="Loading authentication..." />}>
                    <Routes location={location} key={location.pathname}>
                        <Route path="/login" element={<LoginPage />} />
                        <Route path="/register" element={<RegisterPage />} />
                        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                        <Route path="*" element={<Navigate to="/login" replace />} />
                    </Routes>
                </Suspense>
            </AnimatePresence>
        );
    }

    return (
        <div className="app-layout">
            <aside className="sidebar">
                <div className="sidebar-logo">
                    <Sparkles size={24} color="#60a5fa" />
                    <h1>TenderWriter</h1>
                </div>

                <nav className="sidebar-nav">
                    {navItems.map((item) => {
                        if (item.adminOnly && user.role !== 'admin') return null;
                        return (
                            <NavLink
                                key={item.path}
                                to={item.path}
                                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                                end={item.path === '/'}
                                onMouseEnter={() => warmRoute(item.path)}
                                onFocus={() => warmRoute(item.path)}
                                onTouchStart={() => warmRoute(item.path)}
                            >
                                <item.icon size={20} />
                                <span>{item.label}</span>
                            </NavLink>
                        );
                    })}
                </nav>

                <div className="sidebar-footer">
                    <button
                        className="nav-item"
                        onClick={() => setBuddyPanelOpen(true)}
                        style={{
                            background: 'transparent',
                            border: 'none',
                            width: '100%',
                            textAlign: 'left',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            fontSize: 'inherit',
                            color: 'var(--text-secondary)',
                        }}
                    >
                        <PawPrint />
                        <span>Companion</span>
                    </button>
                    <button
                        className="nav-item"
                        onClick={logout}
                        style={{
                            background: 'transparent',
                            border: 'none',
                            width: '100%',
                            textAlign: 'left',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                            fontSize: 'inherit',
                            color: 'var(--text-secondary)',
                        }}
                    >
                        <LogOut />
                        <span>Logout</span>
                    </button>
                </div>
            </aside>

            <main className="main-content">
                <AnimatePresence mode="wait">
                    <motion.div
                        key={location.pathname}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -8 }}
                        transition={{ duration: 0.2 }}
                        style={{ width: '100%' }}
                    >
                        <Suspense fallback={<RouteLoader />}>
                            <Routes location={location}>
                                <Route path="/" element={<DashboardPage />} />
                                <Route path="/proposals" element={<ProposalEditorPage />} />
                                <Route path="/proposals/:id" element={<ProposalEditorPage />} />
                                <Route path="/library" element={<ContentLibraryPage />} />
                                <Route path="/search" element={<SearchPage />} />
                                <Route path="/intelligence" element={<TenderIntelligencePage />} />
                                <Route path="/ingestion" element={<IngestionMonitorPage />} />
                                <Route path="/enrich-graphfy" element={user.role === 'admin' ? <EnrichGraphfyPage /> : <Navigate to="/" />} />
                                <Route path="/tasks" element={<TaskManagerPage />} />
                                <Route path="/observability-kpi" element={user.role === 'admin' ? <ObservabilityKpiPage /> : <Navigate to="/" />} />
                                <Route path="/observability-kpi/:tenderId" element={user.role === 'admin' ? <ObservabilityKpiPage /> : <Navigate to="/" />} />
                                <Route path="/observability-kpi/:tenderId/:section" element={user.role === 'admin' ? <ObservabilityKpiPage /> : <Navigate to="/" />} />
                                <Route path="/observability-kpi/:tenderId/operational-workspace" element={user.role === 'admin' ? <OperationalWorkspacePage /> : <Navigate to="/" />} />
                                <Route path="/markov-state-process" element={user.role === 'admin' ? <MarkovStateProcessPage /> : <Navigate to="/" />} />
                                <Route path="/markov-state-process/:tenderId" element={user.role === 'admin' ? <Navigate to="/markov-state-process" replace /> : <Navigate to="/" />} />
                                <Route path="/data-explorer" element={user.role === 'admin' ? <DataExplorerPage /> : <Navigate to="/" />} />
                                <Route path="/llmsetting" element={user.role === 'admin' ? <LlmSettingPage /> : <Navigate to="/" />} />
                                <Route path="/planningcoverage" element={user.role === 'admin' ? <PlanningCoveragePage /> : <Navigate to="/" />} />
                                <Route path="/components" element={user.role === 'admin' ? <ComponentsPage /> : <Navigate to="/" />} />
                                <Route path="/settings" element={user.role === 'admin' ? <SettingsPage /> : <Navigate to="/" />} />
                                <Route path="/monitor" element={user.role === 'admin' ? <SystemMonitorPage /> : <Navigate to="/" />} />
                                <Route path="/developments" element={user.role === 'admin' ? <DevelopmentsPage /> : <Navigate to="/" />} />
                                <Route path="/permissions" element={user.role === 'admin' ? <Navigate to="/tender-access" replace /> : <Navigate to="/" />} />
                                <Route path="/tender-access" element={user.role === 'admin' ? <TenderPermissionsPage /> : <Navigate to="/" />} />
                                <Route path="/tenders/:id/chat" element={<TenderChatPage />} />
                            </Routes>
                        </Suspense>
                    </motion.div>
                </AnimatePresence>
            </main>

            <BuddyPanel
                buddy={currentBuddy}
                isOpen={buddyPanelOpen}
                onClose={() => setBuddyPanelOpen(false)}
            />
        </div>
    );
}

export default App;
