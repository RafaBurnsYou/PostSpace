const express = require("express");
const session = require("express-session");
const bcrypt = require("bcrypt");
const sqlite3 = require("sqlite3").verbose();
const multer = require("multer");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = 3000;

if (!fs.existsSync("videos")) fs.mkdirSync("videos");
if (!fs.existsSync("public")) fs.mkdirSync("public");

const db = new sqlite3.Database("database.db");

function run(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, params, function (err) {
            if (err) reject(err);
            else resolve(this);
        });
    });
}

function get(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

function all(sql, params = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (err, rows) => {
            if (err) reject(err);
            else resolve(rows);
        });
    });
}

function cleanText(text) {
    return String(text || "").trim();
}

function safeFilename(name) {
    return String(name || "video")
        .replace(/[^\w.\-]+/g, "_")
        .replace(/_+/g, "_");
}

db.exec(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    join_date DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    filename TEXT NOT NULL,
    views INTEGER DEFAULT 0,
    likes INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    video_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS video_likes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    video_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, video_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);
`, (err) => {
    if (err) {
        console.error("Database setup failed:", err);
        process.exit(1);
    }
});

app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use(session({
    secret: "postspace_secret_change_me",
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true
    }
}));

app.use(express.static("public"));
app.use("/videos", express.static("videos"));

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, "videos/");
    },
    filename: function (req, file, cb) {
        const finalName = Date.now() + "-" + safeFilename(file.originalname);
        cb(null, finalName);
    }
});

const upload = multer({ storage });

function requireLogin(req, res, next) {
    if (!req.session.userId) {
        return res.status(401).send("You must be logged in.");
    }
    next();
}

app.get("/api/me", async (req, res) => {
    if (!req.session.userId) {
        return res.json({ loggedIn: false });
    }

    const user = await get(
        "SELECT id, username, join_date FROM users WHERE id = ?",
        [req.session.userId]
    );

    if (!user) {
        req.session.destroy(() => {});
        return res.json({ loggedIn: false });
    }

    res.json({
        loggedIn: true,
        user
    });
});

app.post("/register", async (req, res) => {
    try {
        const username = cleanText(req.body.username);
        const password = cleanText(req.body.password);

        if (username.length < 3) {
            return res.status(400).send("Username must be at least 3 characters.");
        }

        if (password.length < 6) {
            return res.status(400).send("Password must be at least 6 characters.");
        }

        const existing = await get(
            "SELECT id FROM users WHERE username = ?",
            [username]
        );

        if (existing) {
            return res.status(400).send("That username is already taken.");
        }

        const hashed = await bcrypt.hash(password, 10);

        const result = await run(
            "INSERT INTO users (username, password) VALUES (?, ?)",
            [username, hashed]
        );

        req.session.userId = result.lastID;
        res.redirect("/");
    } catch (err) {
        console.error(err);
        res.status(500).send("Registration failed.");
    }
});

app.post("/login", async (req, res) => {
    try {
        const username = cleanText(req.body.username);
        const password = cleanText(req.body.password);

        const user = await get(
            "SELECT * FROM users WHERE username = ?",
            [username]
        );

        if (!user) {
            return res.status(400).send("Invalid username or password.");
        }

        const ok = await bcrypt.compare(password, user.password);

        if (!ok) {
            return res.status(400).send("Invalid username or password.");
        }

        req.session.userId = user.id;
        res.redirect("/");
    } catch (err) {
        console.error(err);
        res.status(500).send("Login failed.");
    }
});

app.post("/logout", (req, res) => {
    req.session.destroy(() => {
        res.redirect("/");
    });
});

app.post("/upload", requireLogin, upload.single("video"), async (req, res) => {
    try {
        const title = cleanText(req.body.title);

        if (!title) {
            return res.status(400).send("Title is required.");
        }

        if (!req.file) {
            return res.status(400).send("Video file is required.");
        }

        const result = await run(
            "INSERT INTO videos (user_id, title, filename) VALUES (?, ?, ?)",
            [req.session.userId, title, req.file.filename]
        );

        res.redirect(`/watch.html?id=${result.lastID}`);
    } catch (err) {
        console.error(err);
        res.status(500).send("Upload failed.");
    }
});

app.get("/api/videos", async (req, res) => {
    try {
        const videos = await all(`
            SELECT
                v.id,
                v.title,
                v.filename,
                v.views,
                v.likes,
                v.created_at,
                u.username AS username,
                (SELECT COUNT(*) FROM comments c WHERE c.video_id = v.id) AS commentCount
            FROM videos v
            JOIN users u ON u.id = v.user_id
            ORDER BY v.id DESC
        `);

        res.json(videos);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Could not load videos." });
    }
});

app.get("/api/videos/:id", async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) {
            return res.status(400).json({ error: "Bad video id." });
        }

        const video = await get(`
            SELECT
                v.id,
                v.title,
                v.filename,
                v.views,
                v.likes,
                v.created_at,
                u.username AS username
            FROM videos v
            JOIN users u ON u.id = v.user_id
            WHERE v.id = ?
        `, [id]);

        if (!video) {
            return res.status(404).json({ error: "Video not found." });
        }

        await run("UPDATE videos SET views = views + 1 WHERE id = ?", [id]);

        const likedByMe = req.session.userId
            ? !!(await get(
                "SELECT id FROM video_likes WHERE user_id = ? AND video_id = ?",
                [req.session.userId, id]
            ))
            : false;

        const updated = await get(
            "SELECT views, likes FROM videos WHERE id = ?",
            [id]
        );

        res.json({
            ...video,
            views: updated.views,
            likes: updated.likes,
            likedByMe
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Could not load video." });
    }
});

app.get("/api/videos/:id/comments", async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id)) {
            return res.status(400).json({ error: "Bad video id." });
        }

        const comments = await all(`
            SELECT
                c.id,
                c.content,
                c.created_at,
                u.username AS username
            FROM comments c
            JOIN users u ON u.id = c.user_id
            WHERE c.video_id = ?
            ORDER BY c.id DESC
        `, [id]);

        res.json(comments);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Could not load comments." });
    }
});

app.post("/api/videos/:id/comments", requireLogin, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const content = cleanText(req.body.content);

        if (!Number.isInteger(id)) {
            return res.status(400).json({ error: "Bad video id." });
        }

        if (!content) {
            return res.status(400).json({ error: "Comment cannot be empty." });
        }

        await run(
            "INSERT INTO comments (user_id, video_id, content) VALUES (?, ?, ?)",
            [req.session.userId, id, content]
        );

        res.json({ ok: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Could not post comment." });
    }
});

app.post("/api/videos/:id/like", requireLogin, async (req, res) => {
    try {
        const id = Number(req.params.id);

        if (!Number.isInteger(id)) {
            return res.status(400).json({ error: "Bad video id." });
        }

        const existing = await get(
            "SELECT id FROM video_likes WHERE user_id = ? AND video_id = ?",
            [req.session.userId, id]
        );

        let liked = false;

        if (existing) {
            await run(
                "DELETE FROM video_likes WHERE user_id = ? AND video_id = ?",
                [req.session.userId, id]
            );
            await run(
                "UPDATE videos SET likes = CASE WHEN likes > 0 THEN likes - 1 ELSE 0 END WHERE id = ?",
                [id]
            );
            liked = false;
        } else {
            await run(
                "INSERT INTO video_likes (user_id, video_id) VALUES (?, ?)",
                [req.session.userId, id]
            );
            await run(
                "UPDATE videos SET likes = likes + 1 WHERE id = ?",
                [id]
            );
            liked = true;
        }

        const updated = await get(
            "SELECT likes FROM videos WHERE id = ?",
            [id]
        );

        res.json({
            liked,
            likes: updated ? updated.likes : 0
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Could not update like." });
    }
});

app.get("/api/users/:username", async (req, res) => {
    try {
        const username = cleanText(req.params.username);

        const user = await get(
            "SELECT id, username, join_date FROM users WHERE username = ?",
            [username]
        );

        if (!user) {
            return res.status(404).json({ error: "User not found." });
        }

        const videos = await all(`
            SELECT
                id,
                title,
                filename,
                views,
                likes,
                created_at
            FROM videos
            WHERE user_id = ?
            ORDER BY id DESC
        `, [user.id]);

        res.json({
            user,
            videos
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Could not load profile." });
    }
});

app.listen(PORT, () => {
    console.log(`PostSpace running on http://localhost:${PORT}`);
});