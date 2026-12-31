const express = require('express');
const bcrypt = require("bcrypt");
const router = express.Router();
const jwt = require('jsonwebtoken');
const jwtAuthenticationFilter = require('../middleware/jwtAuthenticationFilter');
require('dotenv').config();
const oracledb = require("oracledb");
const multer = require("multer");
const fs = require("fs");
const fsPromise = require("fs/promises");
const path = require("path");
const { randomUUID } = require("crypto");

let connection;
router.setConnection = (conn) => {
    connection = conn;
}

const profileDir = path.join(
    __dirname,
    "../uploads/profile"
);

fs.mkdirSync(profileDir, {
    recursive: true
});

const imageExtensions = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp"
};

const profileStorage = multer.diskStorage({

    destination: (req, file, cb) => {

        cb(null, profileDir);

    },

    filename: (req, file, cb) => {

        const ext = imageExtensions[file.mimetype];

        const filename = randomUUID() + ext;

        cb(null, filename);

    }

});

const profileUpload = multer({

    storage: profileStorage,

    limits: {
        fileSize: 5 * 1024 * 1024
    },

    fileFilter: (req, file, cb) => {

        if (!imageExtensions[file.mimetype]) {

            return cb(
                new Error("JPG, PNG, WEBP 이미지만 등록할 수 있습니다.")
            );

        }

        cb(null, true);

    }

});

const saltRounds = Number(process.env.SALT_ROUNDS);


router.post('/join', async (req, res) => {

    const { userId, userPwd, userName } = req.body;
    const hashPwd = await bcrypt.hash(userPwd, saltRounds);

    try {
        console.log(userId, hashPwd, userName);

        const result = await connection.execute(
            `INSERT INTO TBL_USER(USERID, PWD, NAME, STATUS) VALUES(:userId, :hashPwd, :userName, 'C')`,
            { userId, hashPwd, userName },
            { autoCommit: true }
        );

        if (result.rowsAffected == 1) {
            res.json({
                success: true
            });
        } else {
            res.json({
                success: false
            });
        }

    } catch (error) {
        console.error('Error executing delete', error);
        res.status(500).send('Error executing joining new one');
    }
});

router.post('/login', async (req, res) => {
    const { userId, userPwd } = req.body;
    try {
        let query = `SELECT * FROM TBL_USER WHERE USERID = :userId`
        const result = await connection.execute(query, [userId]);
        const columnNames = result.metaData.map(column => column.name);
        // 쿼리 결과를 JSON 형태로 변환
        const rows = result.rows.map(row => {
            // 각 행의 데이터를 컬럼명에 맞게 매핑하여 JSON 객체로 변환
            const obj = {};
            columnNames.forEach((columnName, index) => {
                obj[columnName] = row[index];
            });
            return obj;
        });
        let message = "";
        if (rows.length == 1) {
            let match = await bcrypt.compare(userPwd, rows[0].PWD);
            if (match) {
                message = "로그인 성공!";
                const user = rows[0];
                const token = jwt.sign({ userId: user.USERID, name: user.NAME, status: user.STATUS }, process.env.JWT_KEY, { expiresIn: '1h' });
                return res.json({
                    success: true,
                    message: message,
                    token
                });
            } else {
                message = "비밀번호를 확인해주세요.";
            }
        } else {
            message = "없는 아이디 입니다."
        }

        res.json({
            success: false,
            message: message
        });
    } catch (error) {
        console.error('Error executing query', error);
        res.status(500).json({ success: false });
    }
});

router.get("/:userId", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.params.userId;

    try {

        const result = await connection.execute(
            `SELECT
                U.USERID,
                U.NAME,
                U.NICKNAME,
                U.INTRO,
                U.FOLLOWER,
                U.FOLLOWING,
                U.PROFILE_IMG,
                (
                    SELECT COUNT(*)
                    FROM TBL_FEED F
                    WHERE F.USERID = U.USERID
                ) AS CNT
             FROM TBL_USER U
             WHERE U.USERID = :userId`,
            { userId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        if (result.rows.length === 0) {

            return res.status(404).json({
                success: false,
                message: "회원 정보가 없습니다."
            });

        }

        res.json({
            success: true,
            info: result.rows[0]
        });

    } catch (error) {

        console.error("회원 정보 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "회원 정보 조회에 실패했습니다."
        });

    }

});

router.get('/check', async (req, res) => {
    const { userId } = req.query;

    try {
        let query = `SELECT * FROM TBL_USER WHERE USERID = '${userId}'`;
        const result = await connection.execute(query);
        const columnNames = result.metaData.map(column => column.name);
        // 쿼리 결과를 JSON 형태로 변환
        const rows = result.rows.map(row => {
            // 각 행의 데이터를 컬럼명에 맞게 매핑하여 JSON 객체로 변환
            const obj = {};
            columnNames.forEach((columnName, index) => {
                obj[columnName] = row[index];
            });
            return obj;
        });

        let message = "";
        let checkResult = false;

        if (rows.length > 0) {
            message = "이미 사용중인 아이디 입니다.";
        } else {
            message = "사용 가능한 아이디 입니다.";
            checkResult = true;
        }

        res.json({
            result: checkResult,
            message: message
        });
    } catch (error) {
        console.error('Error executing query', error);
        res.status(500).send('Error executing query');
    }
});







// ========================================
// 프로필 이미지 등록 및 변경
// ========================================

router.post("/profile-image", jwtAuthenticationFilter, (req, res, next) => {

        profileUpload.single("profileImage")(req, res, error => {

            if (error) {
                return res.status(400).json({
                    success: false,
                    message: error.message
                });
            }

            next();

        });

    },

    async (req, res) => {

        const userId = req.user.userId;

        if (!req.file) {

            return res.status(400).json({
                success: false,
                message: "이미지를 선택해주세요."
            });

        }

        // DB에 저장할 이미지 경로
        const profileImg =
            "/uploads/profile/" + req.file.filename;

        try {

            // 1. 프로필 이미지 경로 변경
            const result = await connection.execute(

                `UPDATE TBL_USER
                 SET PROFILE_IMG = :profileImg,
                     UDATETIME = SYSDATE
                 WHERE USERID = :userId`,

                {
                    profileImg,
                    userId
                },

                {
                    autoCommit: true
                }

            );

            // 2. 회원 정보가 없는 경우
            if (result.rowsAffected === 0) {

                await fsPromise.unlink(req.file.path)
                    .catch(console.error);

                return res.status(404).json({
                    success: false,
                    message: "회원 정보가 없습니다."
                });

            }

            // 3. 변경 성공
            res.json({
                success: true,
                message: "프로필 이미지가 변경되었습니다.",
                profileImg: profileImg
            });

        } catch (error) {

            console.error("프로필 이미지 등록 오류:", error);

            // DB 저장 실패 시 업로드된 파일 삭제
            await fsPromise.unlink(req.file.path)
                .catch(console.error);

            res.status(500).json({
                success: false,
                message: "프로필 이미지 변경에 실패했습니다."
            });

        }

    }
);

module.exports = router;