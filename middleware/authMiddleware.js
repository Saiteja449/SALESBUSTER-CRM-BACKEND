import jwt from "jsonwebtoken";
import User from "../models/User.js";
import { getTenantModels, getMasterModels } from "../services/tenantManager.js";
import { verifyUserSessionActive } from "../services/telemetryService.js";
import { isSeatAccessPaused } from "../services/addonEntitlementService.js";

export const isElevatedAdminRole = (role) =>
  role === "super_admin" || role === "developer";

export const protect = async (req, res, next) => {
  let token;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith("Bearer")
  ) {
    token = req.headers.authorization.split(" ")[1];
  } else if (req.headers["x-access-token"]) {
    token = req.headers["x-access-token"];
  } else if (req.body && req.body.token) {
    token = String(req.body.token).replace(/^Bearer\s+/i, "").trim();
  } else if (
    req.headers["x-admin-key"] &&
    (req.headers["x-admin-key"].startsWith("ey") ||
      req.headers["x-admin-key"].startsWith("Bearer "))
  ) {
    token = req.headers["x-admin-key"].replace(/^Bearer\s+/i, "").trim();
  }

  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      const sessionCheck = await verifyUserSessionActive(decoded);
      if (!sessionCheck.active) {
        return res.status(401).json({
          success: false,
          forceLoggedOut: true,
          code: "SESSION_REVOKED",
          message: sessionCheck.reason || "Your session was logged out by an administrator.",
        });
      }

      // Ensure tenant scope comes from verified user token, never unauthenticated headers
      let tenantDbName = decoded.tenantDbName;
      if (decoded.organizationId) {
        try {
          const { Organization } = getMasterModels();
          req.organization = await Organization.findById(decoded.organizationId);
          if (!tenantDbName && req.organization?.tenantDbName) {
            tenantDbName = req.organization.tenantDbName;
          }
        } catch (orgErr) {
          console.error("Error finding organization in authMiddleware:", orgErr.message);
        }
      }

      req.tenantDbName = tenantDbName || null;
      req.tenantModels = tenantDbName ? getTenantModels(tenantDbName) : null;

      // Look up user: if super_admin or developer, check Master AuthUser first
      let user = null;

      if (isElevatedAdminRole(decoded.role)) {
        const { AuthUser } = getMasterModels();
        user = await AuthUser.findById(decoded.id).select("-password");
        if (!user) {
          user = await User.findById(decoded.id).select("-password -otp -otpExpiresAt");
        }
      } else {
        if (req.tenantModels?.User) {
          user = await req.tenantModels.User.findById(decoded.id).select("-password -otp -otpExpiresAt");
        }
        if (!user) {
          const { AuthUser } = getMasterModels();
          user = await AuthUser.findById(decoded.id).select("-password");
        }
        if (!user) {
          user = await User.findById(decoded.id).select("-password -otp -otpExpiresAt");
        }
      }

      if (!user) {
        return res.status(401).json({ success: false, message: "Not authorized, user not found" });
      }

      // Check if individual user account is deactivated
      if (user.status === "inactive") {
        return res.status(403).json({
          success: false,
          accountSuspended: true,
          message: "Your user account is deactivated. Please contact your administrator.",
        });
      }

      req.user = user;
      req.user.role = decoded.role || user.role;
      req.user.tenantDbName = tenantDbName;
      req.user.organizationId = decoded.organizationId || user.organizationId;
      req.user.isOrgOwner = decoded.isOrgOwner || user.isOrgOwner;
      req.user.accountType = req.organization?.accountType || decoded.accountType || "crm";

      // Super admin & developer are exempt from tenant organization suspension checks
      if (!isElevatedAdminRole(req.user.role)) {
        // Ensure organization is loaded
        if (!req.organization && req.user.organizationId) {
          try {
            const { Organization } = getMasterModels();
            req.organization = await Organization.findById(req.user.organizationId);
          } catch (orgErr) {
            console.error("Error loading organization in protect:", orgErr.message);
          }
        }

        // If organization was deleted from DB for this user, reject with 401
        if (!req.organization && req.user.organizationId) {
          return res.status(401).json({
            success: false,
            organizationDeleted: true,
            message: "Your organization workspace no longer exists or was deleted. Please log in again.",
          });
        }

        if (req.organization) {
          if (isSeatAccessPaused(req.organization, req.user)) {
            return res.status(403).json({
              success: false,
              seatAccessPaused: true,
              message: "Your seat is not included in the renewed plan. Ask your organization manager to add a seat or restore your access.",
            });
          }
          if (req.organization.status === "inactive" || req.organization.status === "suspended") {
            return res.status(403).json({
              success: false,
              accountSuspended: true,
              organizationStatus: req.organization.status,
              message: `Your organization workspace (${req.organization.name || "account"}) is currently ${req.organization.status}. Please contact SalesBuster administrator.`,
            });
          }

          if (req.organization.accountType !== "guest" && req.organization.subscriptionEndDate) {
            const isExpired = new Date() > new Date(req.organization.subscriptionEndDate);
            const billingPath = String(req.originalUrl || "").split("?")[0];
            const normalizedPath = billingPath.replace(/\/+$/, "");
            const canManageRenewal = /\/payment\/cashfree\/(create-order|order\/[^/]+|history|orders)$/.test(normalizedPath) || /\/organizations\/my-org$/.test(normalizedPath) || (req.method === "GET" && /\/api\/users$/.test(normalizedPath));
            if (isExpired && !canManageRenewal) {
              return res.status(403).json({
                success: false,
                subscriptionExpired: true,
                message: `Your organization's subscription expired on ${new Date(
                  req.organization.subscriptionEndDate
                ).toLocaleDateString("en-IN", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                })}. Please contact SalesBuster administrator to renew.`,
              });
            }
          }
        }
      }

      return next();
    } catch (error) {
      if (error.name === "TokenExpiredError") {
        return res.status(401).json({ success: false, message: "Not authorized, token expired" });
      }
      return res.status(401).json({ success: false, message: "Not authorized, token invalid" });
    }
  }

  if (!token) {
    return res.status(401).json({ success: false, message: "Not authorized, no token" });
  }
};

/**
 * Middleware that strictly verifies Super Admin authentication using JWT token.
 * Validates token signature, expiration, and super_admin role.
 * Also supports x-admin-key header for backward-compatible server-to-server operations.
 */
export const verifySuperAdmin = async (req, res, next) => {
  const adminApiKey = req.headers["x-admin-key"];
  const configuredApiKey = process.env.ADMIN_API_KEY && process.env.ADMIN_API_KEY.trim();

  let token = null;

  if (
    req.headers.authorization &&
    req.headers.authorization.startsWith("Bearer")
  ) {
    token = req.headers.authorization.split(" ")[1];
  } else if (req.headers["x-access-token"]) {
    token = req.headers["x-access-token"];
  } else if (adminApiKey && (adminApiKey.startsWith("ey") || adminApiKey.startsWith("Bearer "))) {
    token = adminApiKey.replace(/^Bearer\s+/i, "").trim();
  }

  // If token is provided, verify it strictly
  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      const sessionCheck = await verifyUserSessionActive(decoded);
      if (!sessionCheck.active) {
        return res.status(401).json({
          success: false,
          forceLoggedOut: true,
          code: "SESSION_REVOKED",
          message: sessionCheck.reason || "Your session was logged out by an administrator.",
        });
      }

      // Verify role in token payload
      if (!isElevatedAdminRole(decoded.role)) {
        return res.status(403).json({
          success: false,
          message: "Access forbidden: Super Administrator privileges required",
        });
      }

      // Check Master AuthUser registry first
      const { AuthUser } = getMasterModels();
      let user = await AuthUser.findById(decoded.id).select("-password");

      // Fallback to User collection for legacy accounts
      if (!user) {
        user = await User.findById(decoded.id).select(
          "-password -otp -otpExpiresAt"
        );
      }

      if (!user) {
        return res.status(401).json({
          success: false,
          message: "Not authorized, Super Admin user not found",
        });
      }

      if (!isElevatedAdminRole(user.role)) {
        return res.status(403).json({
          success: false,
          message: "Access forbidden: Super Administrator privileges required",
        });
      }

      if (user.status === "inactive") {
        return res.status(403).json({
          success: false,
          message: "Super Admin account is inactive",
        });
      }

      req.user = user;
      req.user.role = user.role;
      return next();
    } catch (error) {
      if (error.name === "TokenExpiredError") {
        return res.status(401).json({
          success: false,
          message: "Not authorized, token expired",
        });
      }
      console.error("Super Admin token verification error:", error);
      return res.status(401).json({
        success: false,
        message: "Not authorized, token invalid",
      });
    }
  }

  // If no token, check if valid configured admin API key is provided (strictly reject default fallback)
  if (configuredApiKey && adminApiKey && adminApiKey === configuredApiKey) {
    req.user = {
      role: "super_admin",
      name: "Super Admin (API Key)",
      isOrgOwner: false,
    };
    return next();
  }

  return res.status(401).json({
    success: false,
    message: "Not authorized, Super Admin token is required",
  });
};

/**
 * Role guard middleware to check if authenticated user is super_admin.
 * If protect was not run before this, it delegates to verifySuperAdmin.
 */
export const requireSuperAdmin = (req, res, next) => {
  if (req.user && isElevatedAdminRole(req.user.role)) {
    return next();
  }

  const adminApiKey = req.headers["x-admin-key"];
  const configuredApiKey = process.env.ADMIN_API_KEY && process.env.ADMIN_API_KEY.trim();
  if (configuredApiKey && adminApiKey && adminApiKey === configuredApiKey) {
    req.user = req.user || {
      role: "super_admin",
      name: "Super Admin (API Key)",
    };
    return next();
  }

  if (req.user) {
    return res.status(403).json({
      success: false,
      message: "Access forbidden: Super Administrator privileges required",
    });
  }

  return verifySuperAdmin(req, res, next);
};

/**
 * Role/Account guard: blocks guest accounts from accessing CRM endpoints.
 * Returns 403 UPGRADE_REQUIRED.
 */
export const requireCrmAccount = (req, res, next) => {
  const accountType =
    req.organization?.accountType ||
    req.user?.accountType ||
    req.userTokenData?.accountType ||
    "crm";

  if (accountType === "guest") {
    return res.status(403).json({
      success: false,
      code: "UPGRADE_REQUIRED",
      message: "A CRM plan is required for this feature.",
    });
  }

  next();
};

/**
 * Role guard: restricts administrative actions to Sales Managers, Admins, Super Admins, or Org Owners.
 */
export const requireManagerOrOwner = (req, res, next) => {
  const role = (req.user?.role || "").toLowerCase().trim();
  if (
    role === "sales manager" ||
    role === "super_admin" ||
    role === "super admin" ||
    role === "admin" ||
    Boolean(req.user?.isOrgOwner)
  ) {
    return next();
  }
  return res.status(403).json({
    success: false,
    message: "Access forbidden: Manager or Administrator privileges required",
  });
};

// Aliases for compatibility
export const requireAuth = protect;
