const mysql = require("mysql2");
const express = require("express");
const cors = require("cors");
const { chromium } = require("playwright");
const Tesseract = require("tesseract.js");
const sharp = require("sharp");
const path = require("path");

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static("public"));

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
});

const db = mysql.createConnection({
    host: "localhost",
    user: "root",
    password: "Siddhu@098",
    database: "attendance_app"
});

db.connect((err) => {
    if (err) {
        console.log("Database connection error:", err);
    } else {
        console.log("MySQL Connected");
    }
});

app.post("/login", async (req, res) => {
    const { username, password, attendanceCode } = req.body; 
    
    if (!username) {
        return res.status(400).json({ success: false, error: "Username is required" });
    }

    // 1. CHECK IF THIS IS A SETUP HANDSHAKE (Unchanged)
    if (attendanceCode === "INITIAL_REGISTRATION_HANDSHAKE") {
        if (!password) {
            return res.status(400).json({ success: false, error: "Password required for profile setup" });
        }
        db.query(
            `INSERT INTO users (username, password) VALUES (?, ?) 
             ON DUPLICATE KEY UPDATE password = VALUES(password)`,
            [username, password],
            (err) => {
                if (err) return res.status(500).json({ success: false, error: "Database save failed" });
                return res.json({ success: true, message: "Profile configured in database!" });
            }
        );
        return;
    }

    // 2. MULTI-USER ATTENDANCE FLOW
    // Instead of looking up 1 user, we pull ALL registered users from the database
    db.query("SELECT username, password FROM users", async (dbErr, rows) => {
        if (dbErr || rows.length === 0) {
            console.log("Error pulling users:", dbErr);
            return res.status(404).json({ success: false, error: "No configured student profiles found." });
        }

        console.log(`[Multi-Bot] Found ${rows.length} profiles. Launching simultaneous instances...`);
        
        // Launch a single browser instance to save system RAM
        let browser;
        try {
            browser = await chromium.launch({ headless: false }); // Change to true later if it slows down your PC

            // Define a single reusable automation function for one student
            const runAutomationForStudent = async (student) => {
                const { username: studentReg, password: studentPass } = student;
                
                // Create an isolated incognito tab context for this specific student
                const context = await browser.newContext();
                const page = await context.newPage();

                try {
                    console.log(`[${studentReg}] Navigating to portal...`);
                    await page.goto("https://student.srmap.edu.in/srmapstudentcorner/StudentLoginPage");
                    
                    await page.fill("#UserName", studentReg);
                    await page.fill("#AuthKey", studentPass);

                    // --- Captcha Processing per tab ---
                    const captchaElement = page.locator('img[src*="captchas"]');
                    // Save unique captcha images per student
                    const captchaPath = `captcha_${studentReg}.png`;
                    const processedPath = `processed_${studentReg}.png`;
                    
                    await captchaElement.screenshot({ path: captchaPath });
                    await sharp(captchaPath).resize(300).grayscale().threshold(150).toFile(processedPath);
                    
                    const resultOCR = await Tesseract.recognize(processedPath, "eng");
                    let captchaText = resultOCR.data.text.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").substring(0, 5);
                    
                    await page.fill("#ccode", captchaText);
                    await page.click('button[type="submit"]');

                    // Wait for successful landing dashboard
                    await page.waitForURL('https://student.srmap.edu.in/srmapstudentcorner/HRDSystem', { timeout: 12000 }); 
                    console.log(`[${studentReg}] Login successful.`);

                    // Navigation
                    await page.locator('text="Academic"').click();
                    await page.locator('text="Student Attendance"').click();

                    const codeInputSelector = '#txtCode'; 
                    await page.waitForSelector(codeInputSelector, { timeout: 8000 });
                    await page.fill(codeInputSelector, attendanceCode);
                    
                    const submitButtonSelector = 'button.btnconfirm:has-text("Submit")';
                    await page.waitForSelector(submitButtonSelector, { timeout: 5000 });
                    await page.click(submitButtonSelector);
                    
                    console.log(`[${studentReg}] SUCCESS: Attendance submitted!`);
                    
                    return { studentReg, success: true };

                } catch (err) {
                    console.log(`[${studentReg}] FAILED:`, err.message);
                    
                    return { studentReg, success: false, error: err.message };
                }
            };

            // 🔥 MAGIC STEP: Map all user records into parallel execution promises
            // This runs all 4-5 students at the exact same fraction of a second!
            const executionResults = await Promise.all(rows.map(student => runAutomationForStudent(student)));

            if (!res.headersSent) {
                return res.json({ 
                    success: true, 
                    message: "Batch process finalized.", 
                    results: executionResults 
                });
            }

        } catch (globalError) {
            console.log("Global thread crash:", globalError.message);
            if (!res.headersSent) {
                return res.status(500).json({ success: false, error: globalError.message });
            }
        }
    });
});

app.listen(5000, () => {
    console.log("Server running on http://localhost:5000");
});