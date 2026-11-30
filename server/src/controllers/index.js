// Controllers — HTTP in/out only. Parse/validate input, call a service, send
// through a view. No DB queries. migration.md §9 layer rules.
import { asyncHandler } from "../utils/asyncHandler.js";
import { HttpError } from "../utils/HttpError.js";
import { clearAuthCookie, setAuthCookie } from "../utils/authToken.js";
import {
  healthView,
  loginView,
  meView,
  profileView,
  publicConfigView,
  adminIntegrationsView,
  invitationCheckView,
  activityView,
  twoFactorSetupView,
  twoFactorStatusView,
} from "../views/index.js";

// navigator.sendBeacon() sends text/plain, which express.text() leaves as a
// string. Every other request arrives as an already-parsed object.
function beaconBody(body) {
  if (typeof body !== "string") return body || {};
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

// -------- Tables --------
export function tableController({ tableService }) {
  return {
    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await tableService.list({ status: req.query.status });
      res.status(200).json(result);
    }),

    add: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const { name } = req.body || {};
      const result = await tableService.add(name);
      res.status(200).json(result);
    }),

    rename: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const { name } = req.body || {};
      const result = await tableService.rename(id, name);
      res.status(200).json(result);
    }),

    status: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const { status } = req.body || {};
      const result = await tableService.status(id, status);
      res.status(200).json(result);
    }),

    archive: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await tableService.archive(id);
      res.status(200).json(result);
    }),

    unarchive: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await tableService.unarchive(id);
      res.status(200).json(result);
    }),

    publicList: asyncHandler(async (req, res) => {
      const result = await tableService.publicList({ holdToken: req.query?.hold });
      res.status(200).json(result);
    }),

    cashierList: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await tableService.cashierList({ status: req.query.status });
      res.status(200).json(result);
    }),
  };
}

// -------- Rates --------
export function rateController({ rateService }) {
  return {
    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await rateService.list();
      res.status(200).json(result);
    }),

    set: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await rateService.set(req.body || {});
      res.status(200).json(result);
    }),

    publicList: asyncHandler(async (req, res) => {
      const result = await rateService.list();
      res.status(200).json(result);
    }),
  };
}

// -------- Sessions --------
export function sessionController({ sessionService }) {
  return {
    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await sessionService.list({
        status: req.query.status,
      });
      res.status(200).json(result);
    }),

    start: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await sessionService.start(
        {
          tableId: req.body?.tableId,
          customerName: req.body?.customerName,
          durationMinutes: req.body?.durationMinutes,
          hours: req.body?.hours,
          minutes: req.body?.minutes,
        },
        user
      );
      res.status(200).json(result);
    }),

    extend: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await sessionService.extend(
        id,
        req.body?.extraMinutes,
        req.body?.minutes,
        user
      );
      res.status(200).json(result);
    }),

    end: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await sessionService.end(id, user);
      res.status(200).json(result);
    }),

    cancel: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await sessionService.cancel(id, user);
      res.status(200).json(result);
    }),
  };
}

// -------- Transactions --------
export function transactionController({ transactionService }) {
  return {
    create: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await transactionService.create(
        {
          sessionId: req.body?.sessionId,
          method: req.body?.method,
          received: req.body?.received,
        },
        user
      );
      res.status(200).json(result);
    }),

    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await transactionService.list({
        from: req.query.from,
        to: req.query.to,
        month: req.query.month,
        method: req.query.method,
      });
      res.status(200).json(result);
    }),

    get: asyncHandler(async (req, res) => {
      const { ref } = req.params || {};
      if (!ref) throw new HttpError(422, "ref is required");
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await transactionService.get(ref);
      res.status(200).json(result);
    }),
  };
}

// -------- Reports --------
export function reportController({ reportService, settingsService }) {
  return {
    daily: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await reportService.daily({ date: req.query.date });
      res.status(200).json(result);
    }),

    monthly: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await reportService.monthly({ month: req.query.month });
      res.status(200).json(result);
    }),

    income: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await reportService.income({
        from: req.query.from,
        to: req.query.to,
      });
      res.status(200).json(result);
    }),

    export: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const exportsCfg = settingsService
        ? await settingsService.exportConfig()
        : { csvExport: true };
      if (!exportsCfg.csvExport) {
        throw new HttpError(403, "CSV export is turned off by the super administrator");
      }
      const result = await reportService.export({
        from: req.query.from,
        to: req.query.to,
        month: req.query.month,
        method: req.query.method,
      });
      res.set(result.headers);
      res.status(200).type("text/csv; charset=utf-8").send(result.body);
    }),
  };
}

// -------- Health --------
export function healthController({ healthService }) {
  return {
    get: asyncHandler(async (req, res) => {
      const data = await healthService.check();
      res.status(200).json(healthView(data));
    }),
  };
}

// -------- Settings --------
export function settingsController({ settingsService, featureAccess }) {
  return {
    publicConfig: asyncHandler(async (req, res) => {
      res.set("Cache-Control", "no-store");
      const { exports, ...integrations } = await settingsService.publicConfig();
      res.status(200).json({ ...publicConfigView(integrations), exports });
    }),
    adminIntegrations: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const data = await settingsService.adminIntegrations();
      res.status(200).json(adminIntegrationsView(data));
    }),
    /** Super admin: activation state plus masked credentials. */
    superAdminIntegrations: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "super_admin") {
        throw new HttpError(403, "super admin only");
      }
      const data = await settingsService.superAdminIntegrations();
      res.status(200).json(adminIntegrationsView(data));
    }),
    superAdminGetAuthRateLimit: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "super_admin") {
        throw new HttpError(403, "super admin only");
      }
      const data = await settingsService.getAuthRateLimit();
      res.status(200).json({ ok: true, authRateLimit: data });
    }),
    superAdminUpdateAuthRateLimit: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "super_admin") {
        throw new HttpError(403, "super admin only");
      }
      const data = await settingsService.updateAuthRateLimit(req.body, {
        id: user.id,
        email: user.email ?? null,
        role: user.role,
      });
      res.status(200).json({ ok: true, authRateLimit: data });
    }),
    /**
     * Super admin: flip one integration and/or change its credentials. A
     * `credentials` payload must also carry the 6-digit authenticator `code`
     * (step-up); the service verifies it before writing.
     */
    superAdminUpdate: asyncHandler(async (req, res) => {
      const { key } = req.params || {};
      if (!key) throw new HttpError(422, "unknown integration");
      const user = req.authUser;
      if (!user || user.role !== "super_admin") {
        throw new HttpError(403, "super admin only");
      }
      const shaped = await settingsService.update(key, req.body || {}, {
        id: user.id,
        email: user.email ?? null,
        role: user.role,
      });
      res.status(200).json({ ok: true, integration: shaped });
    }),
    /** Super admin: RBAC matrix — every feature switch and its state. */
    superAdminFeatureAccess: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "super_admin") {
        throw new HttpError(403, "super admin only");
      }
      if (!featureAccess) {
        throw new HttpError(503, "feature access is unavailable");
      }
      const data = await featureAccess.snapshot();
      res.status(200).json({ ok: true, featureAccess: data });
    }),
    /**
     * Super admin: flip one or more features for admin/cashier accounts.
     * Accepts cells such as `{ features: { "staff.admin": false } }`; unknown
     * features, roles the feature does not apply to, and non-boolean values are
     * rejected before anything is stored.
     */
    superAdminUpdateFeatureAccess: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "super_admin") {
        throw new HttpError(403, "super admin only");
      }
      if (!featureAccess) {
        throw new HttpError(503, "feature access is unavailable");
      }
      const data = await featureAccess.update(req.body || {}, {
        id: user.id,
        email: user.email ?? null,
        role: user.role,
      });
      res.status(200).json({ ok: true, featureAccess: data });
    }),
    /**
     * Super admin: restore every integration to its `.env` defaults. Clears the
     * `*_OVERRIDE` values and saved credentials/toggles, so the same 6-digit
     * authenticator step-up as a credential change is required.
     */
    superAdminReset: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "super_admin") {
        throw new HttpError(403, "super admin only");
      }
      const data = await settingsService.resetToDefaults(
        { id: user.id, email: user.email ?? null, role: user.role },
        req.body && req.body.code
      );
      res.status(200).json({ ok: true, ...data });
    }),
  };
}

// -------- Auth --------
export function authController({ authService, featureAccess }) {
  return {
    login: asyncHandler(async (req, res) => {
      const { email, username, password, recaptchaToken } = req.body || {};
      const identifier = String(email || username || "").trim();
      const result = await authService.login(
        { identifier, password, recaptchaToken },
        req
      );
      // The JWT travels only in the HttpOnly cookie; the body carries just the
      // fields the frontend needs to redirect by role.
      setAuthCookie(res, result.token);
      res.status(200).json(loginView(result.user));
    }),

    logout: asyncHandler(async (req, res) => {
      // Stateless: nothing server-side to destroy. Clearing the cookie and the
      // tokenVersion bump in the service invalidate every token issued so far.
      const result = await authService.logout(req.authUser);
      clearAuthCookie(res);
      res.status(200).json(result);
    }),

    me: asyncHandler(async (req, res) => {
      const userId = req.authUser ? req.authUser.id : null;
      if (!userId) {
        throw new HttpError(401, "not logged in");
      }
      const result = await authService.me(userId);
      // Feature switches for this role: the client hides disabled nav entries
      // and refuses to run their pages. The server enforces the same matrix.
      const features = featureAccess
        ? await featureAccess.enabledFor(result.role)
        : [];
      res.status(200).json(meView({ ...result, features }));
    }),

    /** PUT /api/me/profile — self-service display name and avatar. */
    updateProfile: asyncHandler(async (req, res) => {
      const userId = req.authUser ? req.authUser.id : null;
      if (!userId) {
        throw new HttpError(401, "not logged in");
      }
      const result = await authService.updateProfile(userId, {
        displayName: req.body?.displayName,
        avatarUrl: req.body?.avatarUrl,
        version: req.body?.version,
      });
      res.status(200).json(profileView(result));
    }),

    google: asyncHandler(async (req, res) => {
      const { idToken, email } = req.body || {};
      const result = await authService.google({ idToken, email }, req);
      setAuthCookie(res, result.token);
      res.status(200).json(loginView(result.user));
    }),

    register: asyncHandler(async (req, res) => {
      const {
        token, firstName, lastName, email, password, username, idToken, recaptchaToken,
        acceptedPolicies, termsVersion, privacyVersion,
      } = req.body || {};

      if (idToken) {
        throw new HttpError(422, "cashier signup takes name, username, email and password only");
      }

      const result = await authService.register({
        token, firstName, lastName, email, password, username, recaptchaToken,
        acceptedPolicies, termsVersion, privacyVersion,
        remoteIp: req.ip,
      });
      res.status(200).json(loginView(result.user || result));
    }),

    forgotPassword: asyncHandler(async (req, res) => {
      const { email, recaptchaToken } = req.body || {};
      const result = await authService.forgotPassword(
        { email, recaptchaToken },
        req
      );
      res.status(200).json(result);
    }),

    verifyResetToken: asyncHandler(async (req, res) => {
      const { token } = req.params;
      const result = await authService.verifyResetToken(token);
      res.status(200).json(result);
    }),

    resetPassword: asyncHandler(async (req, res) => {
      const { token, password, recaptchaToken } = req.body || {};
      const result = await authService.resetPassword(
        { token, password, recaptchaToken },
        req
      );
      res.status(200).json(result);
    }),
  };
}

// -------- Super-admin two-factor authentication (TOTP) --------
export function twoFactorController({ twoFactorService }) {
  function requireActor(req) {
    const user = req.authUser;
    if (!user || user.role !== "super_admin") {
      throw new HttpError(403, "super admin only");
    }
    return user;
  }

  return {
    status: asyncHandler(async (req, res) => {
      const user = requireActor(req);
      const result = await twoFactorService.status(user.id);
      res.status(200).json(twoFactorStatusView(result));
    }),

    /**
     * Start pairing another device from the security panel. Adding to an
     * existing setup also needs a current code from an already-paired device.
     * The `label` names the device so it can be told apart in the list.
     */
    setup: asyncHandler(async (req, res) => {
      const user = requireActor(req);
      const result = await twoFactorService.beginEnrollment(
        user.id,
        req.body?.code,
        req.body?.label
      );
      res.status(200).json(twoFactorSetupView(result));
    }),

    enable: asyncHandler(async (req, res) => {
      const { code } = req.body || {};
      if (!code) {
        throw new HttpError(422, "enter the 6-digit code from your authenticator app");
      }
      const user = requireActor(req);
      const result = await twoFactorService.completeEnrollment(user.id, code);
      res.status(200).json(twoFactorStatusView(result));
    }),

    removeDevice: asyncHandler(async (req, res) => {
      const { code } = req.body || {};
      if (!code) {
        throw new HttpError(422, "enter the 6-digit code from your authenticator app");
      }
      const user = requireActor(req);
      const result = await twoFactorService.removeDevice(
        user.id,
        req.params?.id,
        code
      );
      res.status(200).json(twoFactorStatusView(result));
    }),

    disable: asyncHandler(async (req, res) => {
      const { code } = req.body || {};
      if (!code) {
        throw new HttpError(422, "enter the 6-digit code from your authenticator app");
      }
      const user = requireActor(req);
      const result = await twoFactorService.disable(user.id, code);
      res.status(200).json(twoFactorStatusView(result));
    }),

    turnOn: asyncHandler(async (req, res) => {
      const { code } = req.body || {};
      if (!code) {
        throw new HttpError(422, "enter the 6-digit code from your authenticator app");
      }
      const user = requireActor(req);
      const result = await twoFactorService.turnOn(user.id, code);
      res.status(200).json(twoFactorStatusView(result));
    }),
  };
}

// -------- Invitation (public check + admin create/list/revoke) --------
export function invitationController({ invitationService }) {
  return {
    check: asyncHandler(async (req, res) => {
      const { token } = req.params || {};
      if (!token) {
        throw new HttpError(422, "invalid id");
      }
      const result = await invitationService.check(token);
      res.status(200).json(invitationCheckView(result));
    }),

    create: asyncHandler(async (req, res) => {
      const { email, role } = req.body || {};
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      if (role && role !== "cashier" && role !== "admin") {
        throw new HttpError(422, "role must be cashier or admin");
      }
      const result = await invitationService.create({
        email,
        role: role === "admin" ? "admin" : "cashier",
        actorId: user.id,
        frontendUrl: process.env.FRONTEND_URL,
        mailerDryRun: process.env.MAIL_DRY_RUN === "1",
      });
      res.status(200).json(result);
    }),

    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await invitationService.list();
      res.status(200).json(result);
    }),

    revoke: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await invitationService.revoke(id);
      res.status(200).json(result);
    }),
  };
}

// -------- Cashier (admin only) --------
export function cashierController({ cashierService }) {
  return {
    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await cashierService.list({
        status: req.query.status,
        role: req.query.role,
      });
      res.status(200).json(result);
    }),

    update: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await cashierService.update(id, req.body || {});
      res.status(200).json(result);
    }),

    archive: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await cashierService.archive(id, user.id);
      res.status(200).json(result);
    }),

    unarchive: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await cashierService.unarchive(id, user.id);
      res.status(200).json(result);
    }),
  };
}

// -------- Activity log (admin full audit + user self audit) --------
export function activityController({ activityService }) {
  return {
    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || user.role !== "admin") {
        throw new HttpError(401, "not logged in");
      }
      const result = await activityService.list({
        action: req.query.action,
        actorId: req.query.actorId,
        from: req.query.from,
        to: req.query.to,
        limit: req.query.limit,
      });
      res.status(200).json(activityView(result));
    }),

    myList: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user || !user.id) {
        throw new HttpError(401, "not logged in");
      }
      const result = await activityService.list({
        action: req.query.action,
        actorId: String(user.id),
        from: req.query.from,
        to: req.query.to,
        limit: req.query.limit,
      });
      res.status(200).json(activityView(result));
    }),
  };
}

// -------- F&B products (Sprint 5) --------
export function productController({ productService }) {
  return {
    adminList: asyncHandler(async (req, res) => {
      const result = await productService.list({
        status: req.query.status,
        category: req.query.category,
        q: req.query.q,
      });
      res.status(200).json(result);
    }),

    cashierList: asyncHandler(async (req, res) => {
      const result = await productService.cashierList({
        category: req.query.category,
        q: req.query.q,
      });
      res.status(200).json(result);
    }),

    create: asyncHandler(async (req, res) => {
      const result = await productService.add(
        req.body || {},
        req.authUser
      );
      res.status(201).json(result);
    }),

    update: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const result = await productService.update(
        id,
        req.body || {},
        req.authUser
      );
      res.status(200).json(result);
    }),

    archive: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const result = await productService.archive(
        id,
        req.authUser
      );
      res.status(200).json(result);
    }),

    unarchive: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const result = await productService.unarchive(
        id,
        req.authUser
      );
      res.status(200).json(result);
    }),
  };
}

// -------- F&B order lines (Sprint 5) --------
export function orderController({ orderService }) {
  return {
    bill: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const result = await orderService.bill(id);
      res.status(200).json(result);
    }),

    add: asyncHandler(async (req, res) => {
      const { id } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const result = await orderService.add(
        id,
        {
          productId: req.body?.productId,
          qty: req.body?.qty,
        },
        req.authUser
      );
      res.status(200).json(result);
    }),

    update: asyncHandler(async (req, res) => {
      const { id, lineId } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const result = await orderService.update(
        id,
        lineId,
        { qty: req.body?.qty },
        req.authUser
      );
      res.status(200).json(result);
    }),

    remove: asyncHandler(async (req, res) => {
      const { id, lineId } = req.params || {};
      if (!id) throw new HttpError(422, "invalid id");
      const result = await orderService.remove(
        id,
        lineId,
        req.authUser
      );
      res.status(200).json(result);
    }),
  };
}

// -------- Reservations (public, guest) --------
export function reservationController({ reservationService }) {
  return {
    create: asyncHandler(async (req, res) => {
      const result = await reservationService.createReservation(
        req.body || {},
        req.ip
      );
      res.status(200).json(result);
    }),

    // Guest picks a table on the form: soft-lock it for other screens until
    // the booking is sent, the guest leaves, or the lease expires.
    hold: asyncHandler(async (req, res) => {
      const result = await reservationService.holdTable(
        req.body?.tableId,
        req.body?.token
      );
      res.status(200).json(result);
    }),

    releaseHold: asyncHandler(async (req, res) => {
      const body = beaconBody(req.body);
      const result = await reservationService.releaseHold(
        body.tableId,
        body.token
      );
      res.status(200).json(result);
    }),

    get: asyncHandler(async (req, res) => {
      const { ref } = req.params || {};
      const contact = req.query?.contact || req.body?.contactNumber;
      const result = await reservationService.getByRef(ref, contact);
      res.status(200).json(result);
    }),

    list: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const result = await reservationService.listAll();
      res.status(200).json(result);
    }),

    cancel: asyncHandler(async (req, res) => {
      const { ref } = req.params || {};
      const contact = req.query?.contact || req.body?.contactNumber;
      const result = await reservationService.cancel(ref, contact);
      res.status(200).json(result);
    }),

    accept: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const { ref } = req.params || {};
      const result = await reservationService.accept(ref, user.id);
      res.status(200).json(result);
    }),

    reject: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const { ref } = req.params || {};
      const result = await reservationService.reject(ref, user.id);
      res.status(200).json(result);
    }),

    checkIn: asyncHandler(async (req, res) => {
      const user = req.authUser;
      if (!user) {
        throw new HttpError(401, "not logged in");
      }
      const { ref } = req.params || {};
      const result = await reservationService.checkIn(ref, user);
      res.status(200).json(result);
    }),

    getByRef: asyncHandler(async (req, res) => {
      const { ref } = req.params || {};
      const contact = req.query?.contact || req.body?.contactNumber;
      const result = await reservationService.getByRef(ref, contact);
      res.status(200).json(result);
    }),
  };
}
