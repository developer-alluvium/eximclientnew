import React, { Suspense, lazy, useEffect } from "react";
import { ConfigProvider, Spin } from "antd";
import { antdTheme } from "./theme/antdTheme";
import { getJsonCookie, getCookie } from "./utils/cookies";
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  useLocation,
} from "react-router-dom";
import { buildLoginUrl, getFullPath, getSafeRedirectTarget } from "./utils/authRedirect";
import LoginPage from "./pages/LoginPage";
import UserLoginPage from "./pages/UserLoginPage";
import UserRegistrationPage from "./pages/UserRegistrationPage";
import UserDashboard from "./pages/UserDashboard";



import { TabValueProvider } from "./context/TabValueContext";
import { UserContext } from "./context/UserContext";
import { SelectedYearContext } from "./context/SelectedYearContext";
import { ImportersProvider } from "./context/importersContext";
import { WalletProvider } from "./context/WalletContext";
import AppbarComponent from "./components/home/AppbarComponent";
import NetPage from "./components/Net weight/NetPage.jsx";
import HomePage from "./pages/HomePage.jsx";
import SuperAdminDashboard from "./components/SuperAdmin/SuperAdminDashboard.jsx";
import SuperAdminLayout from "./components/SuperAdmin/SuperAdminLayout.jsx";
import ModuleAccessManagement from "./components/SuperAdmin/ModuleAccessManagement.jsx";
import SuperAdminCustomerDetail from "./pages/SuperAdminCustomerDetail.jsx";
import SuperAdminLoginPage from "./pages/SuperAdminLoginPage.jsx";
import ImportVideoPage from "./pages/ImportVideoPage";
import UserManagement from "./pages/UserManagement/UserManagement.jsx";
import EmailVerification from "./pages/EmailVerification.jsx";
import ResetPasswordPage from "./pages/ResetPasswordPage.jsx";
import UserProfile from "./pages/UserProfile.jsx";
import MainLayout from "./pages/MainLayout.jsx";
import CImportDSR from "./components/CImportDSR.jsx";
import CExportDSR from "./components/CExportDSR.jsx";
import CDgftModule from "./components/CDgftModule.jsx";
import AnalyticsOverview from "./components/AnalyticsOverview.jsx";
import TransportModule from "./components/Transport/TransportModule.jsx";
import CFreightForwarding from "./components/FreightForwarding/CFreightForwarding.jsx";
import OpenPointsHome from "./components/open-points/OpenPointsHome";
import MyOpenPoints from "./components/open-points/MyOpenPoints";
import ProjectWorkspace from "./components/open-points/ProjectWorkspace";
import EwayBillForm from "./components/ewaybill/EwayBillForm";
import WalletBillingPage from "./pages/WalletBillingPage";
import AdminWalletControlPage from "./pages/AdminWalletControlPage";
import AdminWalletManagement from "./pages/AdminWalletManagement";
import { useActivityTracker } from "./hooks/useActivityTracker";

const Dashboard = lazy(() => import("./pages/Elock/components/Dashboard.jsx")); // Elock Dashboard
const ElockGPSOperationPage = lazy(() => import("./pages/Elock/pages/ElockGPSOperationPage.jsx")); // Elock Operation Page

const ElockRouteFallback = () => (
  <div
    style={{
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      minHeight: "60vh",
      width: "100%",
    }}
    role="status"
    aria-label="Loading E-Lock map"
  >
    <Spin size="large" />
  </div>
);

// Layout wrapper component to conditionally show header
const LayoutWrapper = ({ children }) => {
  const location = useLocation();
  useActivityTracker();

  // Pages that should not show the header
  const noHeaderPages = [
    "/login",
    "/user/login",

    "/superadmin/login",
    "/user/register",
    "/verify-email",
    "/reset-password",
    "/superadmin-dashboard", // Added
    "/module-access-management",
  ];

  const shouldShowHeader = !noHeaderPages.some((page) =>
    location.pathname.startsWith(page)
  );

  if (shouldShowHeader) {
    return <MainLayout>{children}</MainLayout>;
  }

  return <>{children}</>;
};

// Protected Route component — synchronously redirects unauthenticated users
// while preserving the requested URL (?redirect=... and location state) for post-login navigation.
const ProtectedRoute = ({ children, requiredAuth }) => {
  const location = useLocation();
  const fromTarget = getSafeRedirectTarget(getFullPath(location), "");

  if (requiredAuth === "superadmin" && !getJsonCookie("superadmin_user")) {
    return (
      <Navigate
        to={buildLoginUrl("/login", location)}
        state={fromTarget ? { from: fromTarget } : undefined}
        replace
      />
    );
  }

  if (requiredAuth === "admin" && !getJsonCookie("exim_admin")) {
    return (
      <Navigate
        to={buildLoginUrl("/admin/login", location)}
        state={fromTarget ? { from: fromTarget } : undefined}
        replace
      />
    );
  }

  if (requiredAuth === "user" && !getJsonCookie("exim_user")) {
    return (
      <Navigate
        to={buildLoginUrl("/login", location)}
        state={fromTarget ? { from: fromTarget } : undefined}
        replace
      />
    );
  }

  return children;
};

function App() {
  const [user, setUser] = React.useState(() => {
    // Initialize user state from cookies if available
    const savedUser = getJsonCookie("exim_user");
    return savedUser ? savedUser : null;
  });
  const [selectedYear, setSelectedYear] = React.useState("");

  return (
    <ConfigProvider theme={antdTheme}>
      <BrowserRouter>
        <UserContext.Provider value={{ user, setUser }}>
          <SelectedYearContext.Provider
            value={{ selectedYear, setSelectedYear }}
          >
            <TabValueProvider>
              <ImportersProvider>
                <WalletProvider>
                  <LayoutWrapper>
                  <Routes>
                    {/* Login routes - no header */}
                    <Route path="/login" element={<LoginPage />} />
                    <Route path="/user/login" element={<UserLoginPage />} />

                    <Route
                      path="/superadmin/login"
                      element={<SuperAdminLoginPage />}
                    />
                    {/* User system routes - no header */}
                    <Route
                      path="/user/register"
                      element={<UserRegistrationPage />}
                    />
                    <Route
                      path="/verify-email/:token"
                      element={<EmailVerification />}
                    />
                    <Route
                      path="/reset-password/:token"
                      element={<ResetPasswordPage />}
                    />
                    {/* Protected routes - with header */}
                    <Route
                      path="/user/dashboard"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <UserDashboard />
                        </ProtectedRoute>
                      }
                    />
                    {/* Analytics Overview route */}
                    <Route
                      path="/import-analytics"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <AnalyticsOverview />
                        </ProtectedRoute>
                      }
                    />
                    {/* Elock Routes (code-split with React.lazy + Suspense so mapbox-gl is not in main.js) */}
                    <Route
                      path="/elock"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <Suspense fallback={<ElockRouteFallback />}>
                            <Dashboard />
                          </Suspense>
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/elock/:elockNo"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <Suspense fallback={<ElockRouteFallback />}>
                            <ElockGPSOperationPage />
                          </Suspense>
                        </ProtectedRoute>
                      }
                    />

                    {/* SuperAdmin routes */}
                    <Route
                      path="/superadmin-dashboard"
                      element={
                        <ProtectedRoute requiredAuth="superadmin">
                          <SuperAdminLayout />
                        </ProtectedRoute>
                      }
                    >
                      <Route index element={<SuperAdminDashboard />} />
                      <Route
                        path="customer/:customerId"
                        element={<SuperAdminCustomerDetail />}
                      />
                    </Route>
                    <Route
                      path="/module-access-management"
                      element={
                        <ProtectedRoute requiredAuth="superadmin">
                          <ModuleAccessManagement />
                        </ProtectedRoute>
                      }
                    />
                    {/* Legacy customer routes */}
                    <Route
                      path="/"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <UserDashboard />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/netpage"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <NetPage />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/importdsr"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <CImportDSR />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/export"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <CExportDSR />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/freight-forwarding"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <CFreightForwarding />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/dgft"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <CDgftModule />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/trademasterguide"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <ImportVideoPage />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/transport"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <TransportModule />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/ewaybill"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <EwayBillForm />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/wallet"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <WalletBillingPage />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/billing"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <WalletBillingPage />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/admin/wallet"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <AdminWalletManagement />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/admin/wallet-management"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <AdminWalletManagement />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/admin/wallet-control"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <AdminWalletControlPage />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/open-points"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <OpenPointsHome />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/open-points/my-points"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <MyOpenPoints />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/open-points/assigned-by-me"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <MyOpenPoints viewMode="assigned-by-me" />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/open-points/user/:username/points"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <MyOpenPoints />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/open-points/project/:projectId"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <ProjectWorkspace />
                        </ProtectedRoute>
                      }
                    />
                    <Route
                      path="/user/profile"
                      element={
                        <ProtectedRoute requiredAuth="user">
                          <UserProfile />
                        </ProtectedRoute>
                      }
                    />
                    {/* User Management route - check for admin role */}
                    <Route
                      path="/user-management"
                      element={(() => {
                        const user = getJsonCookie("exim_user");
                        if (!user) {
                          return (
                            <Navigate
                              to="/login?redirect=%2Fuser-management"
                              state={{ from: "/user-management" }}
                              replace
                            />
                          );
                        }

                        try {
                          const userData = user;
                          const isAdmin =
                            userData.role === "admin" ||
                            userData.role === "superadmin";
                          return isAdmin ? <UserManagement /> : <Navigate to="/" replace />;
                        } catch (error) {
                          console.error("Error reading user data:", error);
                          return (
                            <Navigate
                              to="/login?redirect=%2Fuser-management"
                              state={{ from: "/user-management" }}
                              replace
                            />
                          );
                        }
                      })()}
                    />
                  </Routes>
                </LayoutWrapper>
                </WalletProvider>
              </ImportersProvider>
            </TabValueProvider>
          </SelectedYearContext.Provider>
        </UserContext.Provider>
      </BrowserRouter>
    </ConfigProvider>
  );
}

export default App;
