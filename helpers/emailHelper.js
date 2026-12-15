import nodemailer from "nodemailer";
import { generateInvoicePdfBuffer } from "./invoicePdfHelper.js";

let transporter = null;
let transporterConfigKey = null;

export const getSmtpConfig = (env = process.env) => {
  const port = Number(env.SMTP_PORT || 587);
  const secure = port === 465;
  const requestedSecure = env.SMTP_SECURE;
  if (requestedSecure !== undefined && (requestedSecure === "true") !== secure) {
    console.warn(
      `[Email] SMTP_SECURE=${requestedSecure} conflicts with port ${port}. Using ${secure ? "implicit TLS" : "STARTTLS"} for this port.`,
    );
  }
  return {
    host: String(env.SMTP_HOST || "").trim(),
    port,
    secure,
    requireTLS: !secure,
    user: String(env.SMTP_USER || "").trim(),
    // Google displays app passwords in four-character groups. Spaces are not
    // part of the SMTP credential.
    pass: String(env.SMTP_PASS || "").replace(/\s+/g, ""),
    from: String(env.SMTP_FROM || "").trim(),
  };
};

/**
 * Returns a cached, pooled Nodemailer transporter configured for SMTP
 */
export const getTransporter = () => {
  const config = getSmtpConfig();
  if (!config.host || !config.user || !config.pass || !Number.isInteger(config.port) || config.port <= 0) {
    throw new Error("SMTP_HOST, SMTP_USER, SMTP_PASS, and a valid SMTP_PORT are required.");
  }
  const configKey = JSON.stringify(config);
  if (!transporter || transporterConfigKey !== configKey) {
    transporter?.close?.();
    transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: config.secure,
      requireTLS: config.requireTLS,
      family: 4, // Enforce IPv4 to avoid cloud container IPv6 network timeouts
      auth: {
        user: config.user,
        pass: config.pass,
      },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
      pool: true,
      maxConnections: 5,
      maxMessages: 100,
    });
    transporterConfigKey = configKey;
    console.info(`[Email] SMTP transport: ${config.host}:${config.port}, ${config.secure ? "implicit TLS" : "STARTTLS"}`);
  }
  return transporter;
};

/**
 * Verifies the SMTP connection and authentication credentials
 */
export const verifySmtpConnection = async () => {
  try {
    const transport = getTransporter();
    await transport.verify();
    return { success: true, message: "SMTP connection verified successfully" };
  } catch (error) {
    console.error("SMTP verification failed:", error);
    return { success: false, message: error.message, code: error.code };
  }
};

export const sendEmail = async (options) => {
  if (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) {
    console.log(`[Email Mock] Simulated email to ${options?.email}`);
    return true;
  }
  try {
    const transport = getTransporter();
    const config = getSmtpConfig();

    const mailOptions = {
      from: config.from || `"SalesBuster CRM" <${config.user}>`,
      to: options.email,
      subject: options.subject,
      text: options.message,
      html: options.htmlMessage,
      ...(Array.isArray(options.attachments) && options.attachments.length > 0
        ? { attachments: options.attachments }
        : {}),
    };

    const info = await transport.sendMail(mailOptions);
    console.log(`[Email] Successfully sent to ${options.email} (MessageId: ${info?.messageId || "N/A"})`);
    return true;
  } catch (error) {
    console.error(`[Email] Failed to send email to ${options.email}:`, error.message, {
      code: error.code,
      command: error.command,
      responseCode: error.responseCode,
    });
    return false;
  }
};

/**
 * Sends a welcome email with credentials, subscription details, and login URL
 */
export const sendTenantWelcomeEmail = async ({
  organization,
  ownerEmail,
  temporaryPassword,
  loginUrl,
}) => {
  const appLoginUrl =
    loginUrl ||
    process.env.FRONTEND_URL;

  const htmlMessage = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to SalesBuster CRM</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <div style="max-width: 620px; margin: 30px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    
    <!-- Top Gradient Header -->
    <div style="background: linear-gradient(135deg, #0ea5e9 0%, #3b82f6 50%, #6366f1 100%); padding: 36px 30px; text-align: center;">
      <h1 style="margin: 0 0 8px 0; color: #ffffff; font-size: 26px; font-weight: 800; letter-spacing: -0.5px;">SalesBuster CRM</h1>
      <p style="margin: 0; color: #e0f2fe; font-size: 15px; font-weight: 500;">Your AI-Powered Sales Acceleration Workspace</p>
    </div>

    <!-- Main Content -->
    <div style="padding: 32px 30px;">
      <h2 style="margin: 0 0 12px 0; color: #0f172a; font-size: 20px; font-weight: 700;">Welcome to SalesBuster, ${organization.name}! 🎉</h2>
      <p style="margin: 0 0 24px 0; color: #475569; font-size: 14px; line-height: 1.6;">
        ${organization.isTrial ? `Your 3-day free trial workspace is ready${organization.trialEndsAt ? ` through ${new Date(organization.trialEndsAt).toLocaleDateString("en-IN")}` : ""}.` : "Your organization workspace has been successfully provisioned."} You can now manage leads, track team activities, and accelerate your sales pipeline.
      </p>

      <!-- Workspace Details Box -->
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
        <h3 style="margin: 0 0 14px 0; color: #0ea5e9; font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Workspace Details</h3>
        
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Organization Name:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 700; text-align: right;">${organization.name}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Licensed Sales Rep Seats:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 700; text-align: right;">${organization.seats} Representatives</td>
          </tr>
          ${organization.isTrial ? `
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Account:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 700; text-align: right;">3-day free trial</td>
          </tr>` : ""}
        </table>
      </div>

      <!-- Credentials Box -->
      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 20px; margin-bottom: 28px;">
        <h3 style="margin: 0 0 12px 0; color: #15803d; font-size: 14px; font-weight: 700;">🔐 Your Administrator Login Credentials</h3>
        <p style="margin: 0 0 12px 0; color: #166534; font-size: 13px;">Use the credentials below to log in as Organization Owner:</p>
        
        <div style="background: #ffffff; border: 1px dashed #86efac; border-radius: 8px; padding: 14px 18px; margin-bottom: 12px;">
          <div style="margin-bottom: 8px;">
            <span style="font-size: 12px; color: #64748b; font-weight: 600; text-transform: uppercase;">Login Email:</span>
            <div style="font-size: 15px; font-weight: 700; color: #0f172a; font-family: monospace;">${ownerEmail}</div>
          </div>
          <div>
            <span style="font-size: 12px; color: #64748b; font-weight: 600; text-transform: uppercase;">Password:</span>
            <div style="font-size: 16px; font-weight: 800; color: #0284c7; font-family: monospace; letter-spacing: 0.5px;">${temporaryPassword}</div>
          </div>
        </div>

       
      </div>

      <!-- Action Button -->
      <div style="text-align: center; margin-bottom: 28px;">
        <a href="${appLoginUrl}" style="display: inline-block; background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%); color: #ffffff; font-size: 15px; font-weight: 700; text-decoration: none; padding: 14px 32px; border-radius: 10px; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);">
          Log In to SalesBuster Workspace →
        </a>
      </div>

      <p style="margin: 0 0 12px 0; color: #64748b; font-size: 13px; line-height: 1.5;">
        Need to add more user seats or have questions about your workspace? Contact our support team anytime at <a href="mailto:info@salesbuster.ai" style="color: #0284c7; font-weight: 600;">info@salesbuster.ai</a>.
      </p>
    </div>

    <!-- Footer -->
    <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px 30px; text-align: center;">
      <p style="margin: 0 0 4px 0; color: #94a3b8; font-size: 12px;">© ${new Date().getFullYear()} SalesBuster AI CRM. All rights reserved.</p>
      <p style="margin: 0; color: #cbd5e1; font-size: 11px;">Sent from info@salesbuster.ai | Automated Onboarding Notification</p>
    </div>

  </div>
</body>
</html>
  `;

  return await sendEmail({
    email: ownerEmail,
    subject: organization.isTrial
      ? `Your SalesBuster free trial is ready`
      : `Welcome to SalesBuster! Your ${organization.name} Workspace is Ready`,
    message: `Welcome to SalesBuster!\n\nYour organization ${organization.name} has been provisioned.${organization.isTrial ? ` Your 3-day free trial ends on ${organization.trialEndsAt ? new Date(organization.trialEndsAt).toLocaleDateString("en-IN") : "the date shown in your workspace"}.` : ""}\nSeats: ${organization.seats}\n\nLogin URL: ${appLoginUrl}\nEmail: ${ownerEmail}\nPassword: ${temporaryPassword}\n\nPlease change your password upon first login.`,
    htmlMessage,
  });
};

/**
 * Sends a welcome email with credentials to a newly added Sales Representative
 */
export const sendSalesPersonWelcomeEmail = async ({
  salesPersonName,
  salesPersonEmail,
  salesPersonMobile,
  temporaryPassword,
  organizationName,
  loginUrl,
}) => {
  const appLoginUrl =
    loginUrl ||
    process.env.CRM_APP_URL ||
    process.env.APP_URL ||
    process.env.FRONTEND_URL;
  const orgDisplayName = organizationName || "Your Organization";

  const htmlMessage = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to SalesBuster CRM</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <div style="max-width: 600px; margin: 30px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    
    <!-- Top Gradient Header -->
    <div style="background: linear-gradient(135deg, #0ea5e9 0%, #3b82f6 50%, #6366f1 100%); padding: 32px 28px; text-align: center;">
      <h1 style="margin: 0 0 6px 0; color: #ffffff; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;">SalesBuster CRM</h1>
      <p style="margin: 0; color: #e0f2fe; font-size: 14px; font-weight: 500;">Sales Acceleration & Lead Management Workspace</p>
    </div>

    <!-- Main Content -->
    <div style="padding: 30px 28px;">
      <h2 style="margin: 0 0 12px 0; color: #0f172a; font-size: 20px; font-weight: 700;">Welcome to the Team, ${salesPersonName}! 👋</h2>
      <p style="margin: 0 0 20px 0; color: #475569; font-size: 14px; line-height: 1.6;">
        You have been added as a <strong>Sales Representative</strong> for <strong>${orgDisplayName}</strong> on SalesBuster CRM.
        Below are your system-generated login credentials to access your sales workspace:
      </p>

      <!-- Credentials Box -->
      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
        <h3 style="margin: 0 0 14px 0; color: #15803d; font-size: 14px; font-weight: 700;">🔐 Your Login Credentials</h3>
        
        <div style="background: #ffffff; border: 1px dashed #86efac; border-radius: 8px; padding: 14px 18px; margin-bottom: 12px;">
          <div style="margin-bottom: 10px;">
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Login Email:</span>
            <div style="font-size: 15px; font-weight: 700; color: #0f172a; font-family: monospace;">${salesPersonEmail}</div>
          </div>
          ${
            salesPersonMobile
              ? `
          <div style="margin-bottom: 10px;">
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Registered Mobile:</span>
            <div style="font-size: 14px; font-weight: 600; color: #334155;">${salesPersonMobile}</div>
          </div>
          `
              : ""
          }
          <div>
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Password:</span>
            <div style="font-size: 16px; font-weight: 800; color: #0284c7; font-family: monospace; letter-spacing: 0.5px;">${temporaryPassword}</div>
          </div>
        </div>
      </div>

      <!-- Action Button -->
      <div style="text-align: center; margin-bottom: 24px;">
        <a href="${appLoginUrl}" style="display: inline-block; background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%); color: #ffffff; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);">
          Log In to Workspace →
        </a>
      </div>

      <p style="margin: 0; color: #64748b; font-size: 13px; line-height: 1.5;">
        If you have any questions or did not expect this invitation, please contact your team manager or email us at <a href="mailto:info@salesbuster.ai" style="color: #0284c7; font-weight: 600;">info@salesbuster.ai</a>.
      </p>
    </div>

    <!-- Footer -->
    <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 28px; text-align: center;">
      <p style="margin: 0 0 4px 0; color: #94a3b8; font-size: 12px;">© ${new Date().getFullYear()} SalesBuster AI CRM. All rights reserved.</p>
      <p style="margin: 0; color: #cbd5e1; font-size: 11px;">Sent from info@salesbuster.ai | Automated Team Invitation</p>
    </div>

  </div>
</body>
</html>
  `;

  return await sendEmail({
    email: salesPersonEmail,
    subject: `Welcome to ${orgDisplayName}! Your SalesBuster Login Credentials`,
    message: `Hello ${salesPersonName},\n\nYou have been added as a Sales Representative for ${orgDisplayName} on SalesBuster CRM.\n\nYour Login Credentials:\nLogin URL: ${appLoginUrl}\nEmail: ${salesPersonEmail}\n Password: ${temporaryPassword}${salesPersonMobile ? `\nMobile: ${salesPersonMobile}` : ""}\n\nPlease change your password after logging in.\n\nSalesBuster CRM`,
    htmlMessage,
  });
};

/**
 * Sends a security login alert email when a user successfully logs in
 */
export const sendLoginAlertEmail = async ({
  email,
  name,
  ipAddress,
  userAgent,
  loginTime,
}) => {
  const formattedTime = loginTime
    ? new Date(loginTime).toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }) + " IST"
    : new Date().toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }) + " IST";

  const clientIp = ipAddress || "Unknown IP";
  const clientDevice = userAgent || "Unknown Device / Browser";
  const recipientName = name || email.split("@")[0];

  const htmlMessage = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SalesBuster Security Alert: New Login</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <div style="max-width: 600px; margin: 30px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    
    <!-- Top Header -->
    <div style="background: linear-gradient(135deg, #0ea5e9 0%, #3b82f6 50%, #6366f1 100%); padding: 30px 28px; text-align: center;">
      <h1 style="margin: 0 0 6px 0; color: #ffffff; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;">SalesBuster CRM</h1>
      <p style="margin: 0; color: #e0f2fe; font-size: 14px; font-weight: 500;">Security Notification & Account Activity</p>
    </div>

    <!-- Main Content -->
    <div style="padding: 30px 28px;">
      <h2 style="margin: 0 0 12px 0; color: #0f172a; font-size: 20px; font-weight: 700;">🛡️ New Sign-In to Your Account</h2>
      
      <p style="margin: 0 0 20px 0; color: #475569; font-size: 14px; line-height: 1.6;">
        Hello <strong>${recipientName}</strong>, we noticed a successful sign-in to your SalesBuster CRM workspace.
      </p>

      <!-- Details Box -->
      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px 20px; margin-bottom: 24px;">
        <h3 style="margin: 0 0 12px 0; color: #0284c7; font-size: 13px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Sign-In Details</h3>
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Account:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 700; text-align: right;">${email}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Time:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right;">${formattedTime}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">IP Address:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right; font-family: monospace;">${clientIp}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500; vertical-align: top;">Device / Client:</td>
            <td style="padding: 6px 0; color: #334155; font-size: 12px; text-align: right; max-width: 300px; word-break: break-word;">${clientDevice}</td>
          </tr>
        </table>
      </div>

      <div style="background: #fffbeb; border: 1px solid #fef3c7; border-radius: 10px; padding: 14px 18px; margin-bottom: 20px;">
        <p style="margin: 0; color: #92400e; font-size: 13px; line-height: 1.5;">
          <strong>Didn't sign in?</strong> If you did not initiate this login, someone else may have accessed your account. Please reset your password immediately or contact our security team at <a href="mailto:info@salesbuster.ai" style="color: #b45309; font-weight: 600;">info@salesbuster.ai</a>.
        </p>
      </div>

      <p style="margin: 0; color: #94a3b8; font-size: 12px; line-height: 1.5;">
        If this was you, you can safely disregard this message.
      </p>
    </div>

    <!-- Footer -->
    <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 28px; text-align: center;">
      <p style="margin: 0 0 4px 0; color: #94a3b8; font-size: 12px;">© ${new Date().getFullYear()} SalesBuster AI CRM. All rights reserved.</p>
      <p style="margin: 0; color: #cbd5e1; font-size: 11px;">Sent from info@salesbuster.ai | Automated Security Alert</p>
    </div>

  </div>
</body>
</html>
  `;

  return await sendEmail({
    email,
    subject: `Security Alert: New Sign-in to your SalesBuster CRM Account`,
    message: `Hello ${recipientName},\n\nWe detected a successful sign-in to your SalesBuster CRM account.\n\nAccount: ${email}\nTime: ${formattedTime}\nIP Address: ${clientIp}\nDevice: ${clientDevice}\n\nIf you did not perform this login, please contact support immediately at info@salesbuster.ai.\n\nSalesBuster AI CRM`,
    htmlMessage,
  });
};

/**
 * Sends a password reset or updated credentials alert email
 */
export const sendPasswordResetEmail = async ({
  email,
  name,
  temporaryPassword,
  resetUrl,
  loginUrl,
}) => {
  const appLoginUrl =
    loginUrl ||
    process.env.CRM_APP_URL ||
    process.env.APP_URL ||
    process.env.FRONTEND_URL;
  const recipientName = name || email.split("@")[0];

  if (resetUrl && !temporaryPassword) {
    const htmlMessage = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Reset Your SalesBuster CRM Password</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <div style="max-width: 600px; margin: 30px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    <div style="background: linear-gradient(135deg, #0ea5e9 0%, #3b82f6 50%, #6366f1 100%); padding: 30px 28px; text-align: center;">
      <h1 style="margin: 0 0 6px 0; color: #ffffff; font-size: 24px; font-weight: 800;">SalesBuster CRM</h1>
      <p style="margin: 0; color: #e0f2fe; font-size: 14px;">Password Reset Request</p>
    </div>
    <div style="padding: 30px 28px;">
      <h2 style="margin: 0 0 12px 0; color: #0f172a; font-size: 20px; font-weight: 700;">Reset Your Password</h2>
      <p style="margin: 0 0 20px 0; color: #475569; font-size: 14px; line-height: 1.6;">
        Hello <strong>${recipientName}</strong>, click the button below to set a new password for your SalesBuster CRM account (<strong>${email}</strong>). This link expires in <strong>15 minutes</strong>.
      </p>
      <div style="text-align: center; margin: 26px 0;">
        <a href="${resetUrl}" style="display: inline-block; background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%); color: #ffffff; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px;">
          Reset Password →
        </a>
      </div>
      <p style="margin: 0; color: #64748b; font-size: 13px;">If you did not request this, you can safely ignore this email.</p>
    </div>
  </div>
</body>
</html>`;

    return await sendEmail({
      email,
      subject: "Reset Your SalesBuster CRM Password",
      message: `Hello ${recipientName},\n\nReset your SalesBuster CRM password using this link (valid for 15 minutes):\n${resetUrl}\n\nSalesBuster CRM Support: info@salesbuster.ai`,
      htmlMessage,
    });
  }

  const htmlMessage = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>SalesBuster CRM: Credentials Update</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <div style="max-width: 600px; margin: 30px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    
    <!-- Top Header -->
    <div style="background: linear-gradient(135deg, #0ea5e9 0%, #3b82f6 50%, #6366f1 100%); padding: 30px 28px; text-align: center;">
      <h1 style="margin: 0 0 6px 0; color: #ffffff; font-size: 24px; font-weight: 800; letter-spacing: -0.5px;">SalesBuster CRM</h1>
      <p style="margin: 0; color: #e0f2fe; font-size: 14px; font-weight: 500;">Account Credentials Notification</p>
    </div>

    <!-- Main Content -->
    <div style="padding: 30px 28px;">
      <h2 style="margin: 0 0 12px 0; color: #0f172a; font-size: 20px; font-weight: 700;">🔐 Your Updated Login Credentials</h2>
      <p style="margin: 0 0 20px 0; color: #475569; font-size: 14px; line-height: 1.6;">
        Hello <strong>${recipientName}</strong>, your login password for SalesBuster CRM has been updated. You can access your workspace using the credentials below:
      </p>

      <!-- Credentials Box -->
      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
        <h3 style="margin: 0 0 12px 0; color: #15803d; font-size: 14px; font-weight: 700;">Login Credentials</h3>
        
        <div style="background: #ffffff; border: 1px dashed #86efac; border-radius: 8px; padding: 14px 18px; margin-bottom: 12px;">
          <div style="margin-bottom: 8px;">
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Login Email:</span>
            <div style="font-size: 15px; font-weight: 700; color: #0f172a; font-family: monospace;">${email}</div>
          </div>
          <div>
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Password:</span>
            <div style="font-size: 16px; font-weight: 800; color: #0284c7; font-family: monospace; letter-spacing: 0.5px;">${temporaryPassword}</div>
          </div>
        </div>
      </div>

      <!-- Action Button -->
      <div style="text-align: center; margin-bottom: 24px;">
        <a href="${appLoginUrl}" style="display: inline-block; background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%); color: #ffffff; font-size: 15px; font-weight: 700; text-decoration: none; padding: 13px 30px; border-radius: 10px; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);">
          Log In to Workspace →
        </a>
      </div>

      <p style="margin: 0; color: #64748b; font-size: 13px; line-height: 1.5;">
        Please change your password after logging in. If you did not request this update, contact support immediately at <a href="mailto:info@salesbuster.ai" style="color: #0284c7;">info@salesbuster.ai</a>.
      </p>
    </div>

    <!-- Footer -->
    <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 18px 28px; text-align: center;">
      <p style="margin: 0 0 4px 0; color: #94a3b8; font-size: 12px;">© ${new Date().getFullYear()} SalesBuster AI CRM. All rights reserved.</p>
      <p style="margin: 0; color: #cbd5e1; font-size: 11px;">Sent from info@salesbuster.ai | Automated Security Notification</p>
    </div>

  </div>
</body>
</html>
  `;

  return await sendEmail({
    email,
    subject: `SalesBuster CRM: Your Login Credentials Have Been Updated`,
    message: `Hello ${recipientName},\n\nYour SalesBuster CRM credentials have been updated.\n\nLogin URL: ${appLoginUrl}\nEmail: ${email}\nPassword: ${temporaryPassword}\n\nPlease change your password after logging in.\n\nSalesBuster CRM Support: info@salesbuster.ai`,
    htmlMessage,
  });
};

/**
 * Builds the subject, text, and HTML payload for payment receipt emails.
 * Login credentials and temporary password are included ONLY on initial account provisioning.
 */
export const buildPaymentReceiptEmailPayload = ({
  order,
  organization,
  temporaryPassword,
  isNewAccount = false,
  loginUrl,
}) => {
  const customerEmail =
    order.customerDetails?.customerEmail || organization?.email;
  const customerName =
    order.customerDetails?.customerName || organization?.name || "Valued Customer";
  const orgName = organization?.name || "SalesBuster Workspace";
  const appLoginUrl =
    loginUrl ||
    process.env.CRM_APP_URL ||
    process.env.APP_URL ||
    process.env.FRONTEND_URL;

  const rawOrderId = order.orderId || "N/A";
  const shortCode = rawOrderId !== "N/A"
    ? (rawOrderId.split("_").filter(Boolean).pop() || rawOrderId).slice(-8).toUpperCase()
    : "N/A";
  const orderId = rawOrderId !== "N/A" ? `SB-${shortCode}` : "N/A";
  const invoiceNumber = rawOrderId !== "N/A" ? `INV-${shortCode}` : "INV-N/A";
  const gstPercentLabel =
    typeof order.gstRate === "number"
      ? `${order.gstRate <= 1 && order.gstRate > 0 ? Math.round(order.gstRate * 10000) / 100 : order.gstRate}%`
      : "18%";

  const invoicePdfBuffer = generateInvoicePdfBuffer({ order, organization });
  const paymentId =
    order.paymentDetails?.cfPaymentId ||
    order.paymentDetails?.bankReference ||
    order.cfOrderId ||
    "Online (Cashfree)";
  const paymentMethod = (
    order.paymentDetails?.paymentMethod || "Online (UPI / Cards / NetBanking)"
  ).toUpperCase();

  const formattedAmount = Number(order.orderAmount || 0).toLocaleString("en-IN", {
    style: "currency",
    currency: order.orderCurrency || "INR",
    maximumFractionDigits: 2,
  });

  const formattedBaseAmount = order.baseAmount
    ? Number(order.baseAmount).toLocaleString("en-IN", {
        style: "currency",
        currency: order.orderCurrency || "INR",
        maximumFractionDigits: 2,
      })
    : null;

  const formattedGstAmount = order.gstAmount
    ? Number(order.gstAmount).toLocaleString("en-IN", {
        style: "currency",
        currency: order.orderCurrency || "INR",
        maximumFractionDigits: 2,
      })
    : null;

  const paymentDate = order.paymentDetails?.paymentTime
    ? new Date(order.paymentDetails.paymentTime).toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }) + " IST"
    : new Date().toLocaleString("en-IN", {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: "Asia/Kolkata",
      }) + " IST";

  const validityDate = organization?.subscriptionEndDate
    ? new Date(organization.subscriptionEndDate).toLocaleDateString("en-IN", {
        dateStyle: "long",
        timeZone: "Asia/Kolkata",
      })
    : "Active Subscription";

  const rawPlanTitle =
    order.notes ||
    (order.planId === "yearly"
      ? "Yearly Plan (5 Sales Rep Seats, Annual Subscription)"
      : order.planId === "quarterly"
      ? "Quarterly Plan (5 Sales Rep Seats, 3-Month Subscription)"
      : order.purpose === "addon"
      ? `Addon: ${order.addonType || "Feature"}`
      : `${order.planId || "Standard"} Plan`);
  const planTitle = String(rawPlanTitle)
    .replace(/Website Subscription:/gi, "CRM Subscription:")
    .replace(/\s*\(Most Popular\)/gi, "")
    .trim();

  const showInitialCredentials = Boolean(isNewAccount && temporaryPassword);

  const credentialsSectionHtml = showInitialCredentials
    ? `
      <!-- Workspace Login Credentials Box -->
      <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
        <h3 style="margin: 0 0 8px 0; color: #15803d; font-size: 14px; font-weight: 700;">🔐 CRM Access Credentials</h3>
        <p style="margin: 0 0 14px 0; color: #166534; font-size: 13px;">Your workspace <strong>${orgName}</strong> is active. Use these details to access your CRM:</p>
        
        <div style="background: #ffffff; border: 1px dashed #86efac; border-radius: 8px; padding: 14px 18px; margin-bottom: 12px;">
          <div style="margin-bottom: 8px;">
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">CRM URL:</span>
            <div style="font-size: 14px; font-weight: 700; color: #0284c7; font-family: monospace;">${appLoginUrl}</div>
          </div>
          <div style="margin-bottom: 8px;">
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Login Email:</span>
            <div style="font-size: 15px; font-weight: 700; color: #0f172a; font-family: monospace;">${customerEmail}</div>
          </div>
          <div>
            <span style="font-size: 11px; color: #64748b; font-weight: 600; text-transform: uppercase;">Temporary Password:</span>
            <div style="font-size: 15px; font-weight: 700; color: #0284c7; font-family: monospace; letter-spacing: 0.5px;">${temporaryPassword}</div>
          </div>
        </div>
        <p style="margin: 0; color: #64748b; font-size: 12px;">* For security reasons, please change your password after logging in.</p>
      </div>
    `
    : "";

  const htmlMessage = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Payment Receipt - SalesBuster CRM</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f1f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #1e293b;">
  <div style="max-width: 620px; margin: 30px auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 10px 25px rgba(0,0,0,0.06); border: 1px solid #e2e8f0;">
    
    <!-- Top Gradient Header -->
    <div style="background: linear-gradient(135deg, #0ea5e9 0%, #3b82f6 50%, #6366f1 100%); padding: 36px 30px; text-align: center;">
      <h1 style="margin: 0 0 8px 0; color: #ffffff; font-size: 26px; font-weight: 800; letter-spacing: -0.5px;">SalesBuster CRM</h1>
      <p style="margin: 0; color: #e0f2fe; font-size: 15px; font-weight: 500;">Payment Receipt & Subscription Confirmation</p>
    </div>

    <!-- Main Content -->
    <div style="padding: 32px 30px;">
      <!-- Success Badge -->
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="display: inline-block; background-color: #dcfce7; color: #15803d; font-size: 13px; font-weight: 700; padding: 6px 16px; border-radius: 20px; text-transform: uppercase; letter-spacing: 0.5px;">
          ✓ Payment Received & Verified
        </span>
        <h2 style="margin: 12px 0 6px 0; color: #0f172a; font-size: 22px; font-weight: 700;">Thank You, ${customerName}!</h2>
        <p style="margin: 0; color: #64748b; font-size: 14px;">Your payment has been successfully processed via Cashfree Payment Gateway.</p>
      </div>

      <!-- Receipt Summary Box -->
      <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 20px; margin-bottom: 24px;">
        <div style="padding-bottom: 12px; margin-bottom: 14px; border-bottom: 1px solid #e2e8f0;">
          <table style="width: 100%; border-collapse: collapse;">
            <tr>
              <td style="color: #64748b; font-size: 13px; font-weight: 600; text-transform: uppercase;">Amount Paid:</td>
              <td style="color: #0284c7; font-size: 24px; font-weight: 800; text-align: right;">${formattedAmount}</td>
            </tr>
          </table>
        </div>
        
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Invoice Number:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 700; text-align: right; font-family: monospace;">${invoiceNumber}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Order ID:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right; font-family: monospace;">${orderId}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Plan / Service:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 700; text-align: right;">${planTitle}</td>
          </tr>
          ${
            order.additionalReps
              ? `
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Sales Rep Seats:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right;">${5 + Number(order.additionalReps)} Reps (5 Base + ${order.additionalReps} Additional)</td>
          </tr>
          `
              : ""
          }
          ${
            formattedBaseAmount
              ? `
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Subtotal (Base Price):</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right;">${formattedBaseAmount}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Goods &amp; Services Tax (${gstPercentLabel} GST):</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right;">${formattedGstAmount || "₹0.00"}</td>
          </tr>
          `
              : ""
          }
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Payment Reference:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right; font-family: monospace;">${paymentId}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Payment Method:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right;">${paymentMethod}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Transaction Date:</td>
            <td style="padding: 6px 0; color: #0f172a; font-weight: 600; text-align: right;">${paymentDate}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #64748b; font-weight: 500;">Subscription Valid Until:</td>
            <td style="padding: 6px 0; color: #16a34a; font-weight: 700; text-align: right;">${validityDate}</td>
          </tr>
        </table>
      </div>

      ${credentialsSectionHtml}

      <!-- Action Button -->
      <div style="text-align: center; margin-bottom: 28px;">
        <a href="${appLoginUrl}" style="display: inline-block; background: linear-gradient(135deg, #0284c7 0%, #2563eb 100%); color: #ffffff; font-size: 15px; font-weight: 700; text-decoration: none; padding: 14px 32px; border-radius: 10px; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.25);">
          ${showInitialCredentials ? "Log In to Your SalesBuster Workspace →" : "Access Your CRM Dashboard →"}
        </a>
      </div>

      <p style="margin: 0 0 12px 0; color: #64748b; font-size: 13px; line-height: 1.5;">
        Have questions about your subscription or need support? Contact our customer success team anytime at <a href="mailto:info@salesbuster.ai" style="color: #0284c7; font-weight: 600;">info@salesbuster.ai</a>.
      </p>
    </div>

    <!-- Footer -->
    <div style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px 30px; text-align: center;">
      <p style="margin: 0 0 4px 0; color: #94a3b8; font-size: 12px;">© ${new Date().getFullYear()} SalesBuster AI CRM. All rights reserved.</p>
      <p style="margin: 0; color: #cbd5e1; font-size: 11px;">Official Tax Invoice & Receipt | Cashfree Merchant Partner</p>
    </div>

  </div>
</body>
</html>
  `;

  const subject = `Tax Invoice (${invoiceNumber}) & Payment Receipt: ${planTitle}`;
  const message = `Thank you for your payment!\n\nInvoice Number: ${invoiceNumber}\nOrder ID: ${orderId}\nPlan: ${planTitle}\nAmount Paid: ${formattedAmount}\nPayment Method: ${paymentMethod}\nPayment Reference: ${paymentId}\nValid Until: ${validityDate}\n\nYour PDF Tax Invoice (${invoiceNumber}.pdf) is attached to this email.\n\n${
    showInitialCredentials
      ? `Your Login Credentials:\nLogin URL: ${appLoginUrl}\nEmail: ${customerEmail}\nPassword: ${temporaryPassword}\n\nPlease change your password upon logging in.\n\n`
      : `CRM Login URL: ${appLoginUrl}\n\n`
  }SalesBuster CRM Support: info@salesbuster.ai`;

  return {
    email: customerEmail,
    subject,
    message,
    htmlMessage,
    invoiceNumber,
    showInitialCredentials,
    appLoginUrl,
    attachments: [
      {
        filename: `${invoiceNumber}.pdf`,
        content: invoicePdfBuffer,
        contentType: "application/pdf",
      },
    ],
  };
};

/**
 * Sends a formal payment receipt & subscription confirmation email
 */
export const sendPaymentReceiptEmail = async ({
  order,
  organization,
  temporaryPassword,
  isNewAccount = false,
  loginUrl,
}) => {
  const payload = buildPaymentReceiptEmailPayload({
    order,
    organization,
    temporaryPassword,
    isNewAccount,
    loginUrl,
  });
  return await sendEmail(payload);
};
