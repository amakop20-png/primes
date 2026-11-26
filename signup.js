// signup.js
// Depends on signupUser()/setAuthToken()/setSession() from api.js — make sure
// api.js is included BEFORE this file:
//   <script src="api.js"></script>
//   <script src="signup.js"></script>
// (plain scripts, no type="module" needed — signupUser is a global function)


// ==============================
// Small helper: escape text before injecting into innerHTML
// ==============================
function escapeHTML(str) {
    const div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
}


// ==============================
// Toast Notification
// ==============================
function showToast(message, type = "info") {
    const colors = {
        success: "#47D764",
        error: "#ff355b",
        info: "#2F86EB",
        warning: "#FFC021"
    };

    const titles = {
        success: "Success!",
        error: "Error!",
        info: "Info!",
        warning: "Warning!"
    };

    const toast = document.createElement("div");

    toast.style.cssText = `
        position: fixed;
        top: 20px;
        right: 20px;
        width: 350px;
        max-width: calc(100% - 40px);
        padding: 16px 20px;
        background: white;
        border-left: 5px solid ${colors[type]};
        border-radius: 8px;
        box-shadow: 0 8px 25px rgba(0,0,0,0.15);
        z-index: 9999;
        font-family: Arial, sans-serif;
        animation: slideIn 0.3s ease;
    `;

    toast.innerHTML = `
        <div style="display:flex; align-items:center; gap:12px;">
            <span style="
                font-size:25px;
                color:${colors[type]};
                font-weight:bold;
            ">
                ${type === "success" ? "✓" :
                  type === "error" ? "✗" :
                  type === "warning" ? "⚠" : "ℹ"}
            </span>

            <div style="flex:1;">
                <strong>${titles[type]}</strong>
                <p style="margin:5px 0 0; color:#555; font-size:13px;">
                    ${escapeHTML(message)}
                </p>
            </div>

            <button
                style="
                    border:none;
                    background:none;
                    font-size:22px;
                    cursor:pointer;
                    color:#999;
                "
            >×</button>
        </div>
    `;

    document.body.appendChild(toast);

    toast.querySelector("button").onclick = () => {
        toast.remove();
    };

    setTimeout(() => {
        toast.remove();
    }, 5000);
}


// ==============================
// Validation
// ==============================
function isValidUsername(username) {
    return /^[a-zA-Z0-9_]{3,}$/.test(username);
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidPhoneNumber(phone) {
    return /^\+?[0-9]{7,15}$/.test(phone);
}


// ==============================
// Password Show / Hide
// ==============================
function initPasswordToggle() {
    document.querySelectorAll(".password-toggle").forEach(button => {
        button.addEventListener("click", () => {
            const input = button.parentElement.querySelector("input");
            if (!input) return;

            if (input.type === "password") {
                input.type = "text";
                button.textContent = "🙈";
            } else {
                input.type = "password";
                button.textContent = "👁️";
            }
        });
    });
}


// ==============================
// Form
// ==============================

function initForm() {

    const form = document.getElementById("registerForm");

    if (!form) {
        console.error("registerForm not found");
        return;
    }

    // Capture ?ref= query parameter from URL and preserve across registration
    try {
        const params = new URLSearchParams(window.location.search || "");
        const urlRef = (
            params.get("ref") ||
            params.get("referral") ||
            params.get("referral_code") ||
            params.get("referralCode") ||
            ""
        ).trim();
        const refInput = document.getElementById("referral_code");
        if (urlRef) {
            sessionStorage.setItem("nuraxq_referral_code", urlRef);
            if (refInput) refInput.value = urlRef;
        } else {
            const storedRef = (sessionStorage.getItem("nuraxq_referral_code") || "").trim();
            if (storedRef && refInput && !refInput.value.trim()) {
                refInput.value = storedRef;
            }
        }
        if (refInput) {
            refInput.addEventListener("input", () => {
                const val = refInput.value.trim();
                const refErrEl = document.getElementById("referral-error");
                if (refErrEl) {
                    refErrEl.style.display = "none";
                    refErrEl.textContent = "";
                }
                refInput.style.borderColor = "";
                if (val) sessionStorage.setItem("nuraxq_referral_code", val);
                else sessionStorage.removeItem("nuraxq_referral_code");
            });
        }
    } catch (_) {}

    let isSubmitting = false;

    form.addEventListener("submit", async function (event) {

        event.preventDefault();

        if (isSubmitting) return;

        const firstName = document.getElementById("firstName")?.value.trim();
        const lastName = document.getElementById("lastName")?.value.trim();
        const username = document.getElementById("username")?.value.trim();
        const email = document.getElementById("email")?.value.trim();
        const phoneNumber = document.getElementById("phoneNumber")?.value.trim();
        const password = document.getElementById("password")?.value;
        const confirmPassword =
            document.getElementById("confirm_password")?.value;
        const acceptTerms =
            document.getElementById("accept_terms")?.checked;


        const refInputEl = document.getElementById("referral_code");
        const referralCode = refInputEl
            ? refInputEl.value.trim().toUpperCase()
            : (sessionStorage.getItem("nuraxq_referral_code") || "").trim().toUpperCase();
        if (refInputEl && !referralCode) {
            sessionStorage.removeItem("nuraxq_referral_code");
        }

        // ==============================
        // Validation
        // ==============================

        if (!firstName) {
            showToast("First name is required", "error");
            return;
        }

        if (!lastName) {
            showToast("Last name is required", "error");
            return;
        }

        if (!username) {
            showToast("Username is required", "error");
            return;
        }

        if (!isValidUsername(username)) {
            showToast(
                "Username must be at least 3 characters and contain only letters, numbers, and underscores",
                "error"
            );
            return;
        }

        if (!email) {
            showToast("Email is required", "error");
            return;
        }

        if (!isValidEmail(email)) {
            showToast("Please enter a valid email address", "error");
            return;
        }

        if (!phoneNumber) {
            showToast("Phone number is required", "error");
            return;
        }

        if (!isValidPhoneNumber(phoneNumber)) {
            showToast("Please enter a valid phone number", "error");
            return;
        }

        if (!password) {
            showToast("Password is required", "error");
            return;
        }

        if (password.length < 8) {
            showToast(
                "Password must be at least 8 characters",
                "error"
            );
            return;
        }

        if (password !== confirmPassword) {
            showToast("Passwords do not match", "error");
            return;
        }

        if (!acceptTerms) {
            showToast(
                "You must accept the Terms & Conditions",
                "error"
            );
            return;
        }


        // ==============================
        // Button Loading
        // ==============================

        const button = document.getElementById("registerBtn");
        const spinner = document.getElementById("btnSpinner");

        isSubmitting = true;
        if (button) button.disabled = true;
        if (spinner) spinner.style.display = "inline-block";


        // ==============================
        // Send Signup Request — via signupUser() from api.js.
        // signupUser() already wraps apiRequest('/api/signup', ...) with
        // suppressAuthRedirect: true baked in — same fix login.js applies
        // to loginUser(). Without it, a 401 here (unlikely, but possible)
        // would wipe tokens and bounce to login.html mid-signup, which
        // makes no sense on a page the user isn't logged into yet.
        // ==============================

        try {
            const signupPayload = {
                username,
                email,
                password,
                firstName,
                lastName,
                phoneNumber
            };
            if (referralCode) {
                signupPayload.referralCode = referralCode.toUpperCase();
            }

            const result = await signupUser(signupPayload);

            const ownRefCode = result.referralCode || result.user?.referralCode || '';
            const successToastMsg = ownRefCode
                ? `${result.message || "Registration successful"} Your referral code: ${ownRefCode}`
                : (result.message || "Account created successfully!");
            showToast(successToastMsg, "success");

            // If token returned on signup, store it and route to dashboard with announcement popup
            const token = result.accessToken || result.token || result.access_token || result.data?.token || result.data?.accessToken;
            const displayName = [firstName, lastName].filter(Boolean).join(' ') || username || 'User';
            const userKey = (email || username || 'user').toLowerCase().trim();

            sessionStorage.setItem('just_logged_in', 'true');
            sessionStorage.setItem('just_signed_up', 'true');
            sessionStorage.removeItem(`nuraxq_login_ann_dismissed_${userKey}`);
            sessionStorage.removeItem('nuraxq_login_ann_dismissed_user');

            // Clear any lingering session or wallet data from another user
            if (typeof clearAuth === 'function') clearAuth();

            if (token) {
                setAuthToken(token);
                const userObj = result.user || result.data?.user || result.data || { firstName, lastName, username, email, phoneNumber };
                setSession({ ...userObj, name: displayName, loggedAt: new Date().toISOString() });
            }

            // Sync with admin dashboard records
            try {
                const users = JSON.parse(localStorage.getItem('primes_users') || '[]');
                const userEmail = (email || '').toLowerCase();
                const exists = users.some(u => (u.email && u.email.toLowerCase() === userEmail));
                if (!exists && (userEmail || displayName)) {
                    users.unshift({
                        name: displayName,
                        email: userEmail || `${username}@nuraxq.com`,
                        phone: phoneNumber || '—',
                        balance: '0',
                        role: 'user',
                        createdAt: new Date().toISOString()
                    });
                    localStorage.setItem('primes_users', JSON.stringify(users));
                }
                const activity = JSON.parse(localStorage.getItem('primes_activity') || '[]');
                activity.unshift({
                    type: 'signup',
                    message: `New user registered: ${displayName}`,
                    username: displayName,
                    timestamp: new Date().toISOString()
                });
                localStorage.setItem('primes_activity', JSON.stringify(activity.slice(0, 100)));
            } catch (_) {}

            sessionStorage.removeItem("nuraxq_referral_code");
            form.reset();

            setTimeout(() => {
                window.location.href = token ? "dashboard.html" : "login.html";
            }, 1200);

        } catch (error) {

            console.error("Signup error:", error);

            const errMsg = error.message || "Something went wrong. Please try again.";
            if (/referral/i.test(errMsg)) {
                const refInput = document.getElementById("referral_code");
                const refErrEl = document.getElementById("referral-error");
                if (refErrEl) {
                    refErrEl.textContent = errMsg + " Clear the referral field to sign up without a code.";
                    refErrEl.style.display = "block";
                }
                if (refInput) {
                    refInput.style.borderColor = "#ff355b";
                    refInput.focus();
                }
            }

            // apiRequest() already produces a clean, user-friendly
            // message for every status code it knows about.
            showToast(errMsg, "error");

        } finally {

            isSubmitting = false;
            if (button) button.disabled = false;

            if (spinner) {
                spinner.style.display = "none";
            }
        }

    });
}


// ==============================
// Toast Animation
// ==============================
if (!document.getElementById("toast-slide-in-style")) {
    const toastStyle = document.createElement("style");
    toastStyle.id = "toast-slide-in-style";

    toastStyle.textContent = `
        @keyframes slideIn {
            from {
                transform: translateX(100%);
                opacity: 0;
            }

            to {
                transform: translateX(0);
                opacity: 1;
            }
        }
    `;

    document.head.appendChild(toastStyle);
}


// ==============================
// Start
// ==============================
document.addEventListener("DOMContentLoaded", () => {
    initPasswordToggle();
    initForm();
});

// Explicit global exports ensuring inline handlers or external calls never throw 'signup is not defined'
if (typeof window !== "undefined") {
    if (typeof signupUser === "function") {
        window.signupUser = signupUser;
        window.signup = signupUser;
    }
}