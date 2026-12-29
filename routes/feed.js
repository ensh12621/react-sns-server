const express = require('express');
const oracledb = require("oracledb");
const bcrypt = require("bcrypt");
const router = express.Router();
const jwt = require('jsonwebtoken');
require('dotenv').config();
const multer = require("multer");
const fs = require("fs");
const fsPromise = require("fs/promises");
const { randomUUID } = require("crypto");

let connection;
router.setConnection = (conn) => {
    connection = conn;
}

fs.mkdirSync("uploads/", { recursive: true });

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, "uploads/");
    },
    filename: (req, file, cb) => {
        // 한글 파일명이 깨지는 환경에서 사용
        const decodedName = Buffer.from(file.originalname, "latin1").toString("utf8");

        // 파일 이름이 중복되지 않도록 고유한 값 추가
        cb(null, Date.now() + "-" + randomUUID() + "-" + decodedName);
    }
});

const upload = multer({
    storage,
    limits: {
        files: 10,
        fileSize: 10 * 1024 * 1024
    }
});

// 피드 등록 및 파일 업로드
router.post("/", upload.array("file"), async (req, res) => {
    const { userId, title, content } = req.body;
    const files = req.files || [];


    try {

        // 1. 피드 등록
        const result = await connection.execute(
            `INSERT INTO TBL_FEED(ID, USERID, TITLE, CONTENT)
             VALUES(FEED_SEQ.NEXTVAL, :userId, :title, :content)
             RETURNING ID INTO :feedId`,
            {
                userId, title, content,
                feedId: {
                    dir: oracledb.BIND_OUT,
                    type: oracledb.NUMBER
                }
            },
            { autoCommit: false }
        );

        // 2. 방금 등록한 피드의 PK 가져오기
        const feedId = result.outBinds.feedId[0];

        // 3. 업로드된 파일 정보를 하나씩 DB에 저장
        for (let file of files) {
            let filename = file.filename;
            let destination = file.destination;

            await connection.execute(
                `INSERT INTO TBL_FEED_IMG
                 VALUES(FEED_IMG_SEQ.NEXTVAL, :feedId, :filename, :destination)`,
                [feedId, filename, "/" + destination + filename],
                { autoCommit: false }
            );
        }

        // 4. 모든 INSERT가 성공하면 COMMIT
        await connection.commit();

        res.json({
            message: "추가되었습니다.",
            success: true,
            feedId: feedId
        });

    } catch (error) {
        console.error("error => ", error);

        // 5. 오류가 발생하면 DB 작업을 모두 취소
        if (connection) {
            await connection.rollback().catch(console.error);
        }

        // 6. 이미 업로드된 실제 파일들도 삭제
        for (let file of files) {
            await fsPromise.unlink(file.path).catch(console.error);
        }

        res.status(500).json({
            message: "에러가 발생했습니다.",
            success: false
        });

    }
});


router.get("/comment/:feedId", async (req, res) => {

    const {feedId} = req.params;


    try {
        const query = `SELECT * FROM TBL_FEED_COMMENT WHERE FEEDID = :feedId`;

        const result = await connection.execute(query, [feedId]);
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

        res.json({
            success:true,
            commentList: rows
        });


    } catch (err) {
        console.log(err);
        res.status(500).json({
            message: "에러가 발생했습니다.",
            success: false
        });
    }
});


// 피드 등록 및 파일 업로드
router.post("/register", upload.array("file"), async (req, res) => {
    const { category, title, content, userId } = req.body;
    const files = req.files || [];
    console.log('files => ' + files);
    console.log(category, title, content, userId);


    try {

        // 1. 피드 등록
        const result = await connection.execute(
            `INSERT INTO TBL_FEED(ID, USERID, TITLE, CONTENT)
             VALUES(FEED_SEQ.NEXTVAL, :userId, :title, :content)
             RETURNING ID INTO :feedId`,
            {
                userId, title, content,
                feedId: {
                    dir: oracledb.BIND_OUT,
                    type: oracledb.NUMBER
                }
            },
            { autoCommit: false }
        );


        // // 2. 방금 등록한 피드의 PK 가져오기
        const feedId = result.outBinds.feedId[0];

        console.log(`feedId:${feedId}`);

        // // 3. 업로드된 파일 정보를 하나씩 DB에 저장
        for (let file of files) {
            let filename = file.filename;
            let destination = file.destination;
            console.log(filename, destination);
            const insertResult = await connection.execute(
                `INSERT INTO TBL_FEED_IMG
                 VALUES(FEED_IMG_SEQ.NEXTVAL, :feedId, :filename, :destination)`,
                [feedId, filename, "/" + destination + filename],
                { autoCommit: false }
            );

            console.log(`insertResult => ${insertResult}`);
        }

        // // 4. 모든 INSERT가 성공하면 COMMIT
        await connection.commit();

        res.json({
            message: "추가되었습니다.",
            success: true,
            feedId: feedId
        });

    } catch (error) {
        console.error("error => ", error);

        // 5. 오류가 발생하면 DB 작업을 모두 취소
        if (connection) {
            await connection.rollback().catch(console.error);
        }

        // 6. 이미 업로드된 실제 파일들도 삭제
        for (let file of files) {
            await fsPromise.unlink(file.path).catch(console.error);
        }

        res.status(500).json({
            message: "에러가 발생했습니다.",
            success: false
        });

    }
});


// comment start

router.post('/comment', async (req, res) => {

    const { content, userId, feedId } = req.body;

    try {
        console.log("data ==> ", content, userId, feedId);
        const result = await connection.execute(
            `INSERT INTO TBL_FEED_COMMENT VALUES(FEED_COMMENT_SEQ.NEXTVAL, :feedId, :userId, :content, SYSDATE)`,
            { feedId, userId, content },
            { autoCommit: true }
        );

        if (result.rowsAffected == 1) {
            res.json({
                success: true,
                message: "등록완료"
            });
        } else {
            res.json({
                success: false,
                message: "등록실패"
            });
        }

    } catch (error) {
        console.error('Error executing delete', error);
        res.status(500).send('Error executing joining new one');
    }
});



// comment end


router.get("/:userId", async (req, res) => {
    const { userId } = req.params;

    try {
        const query = `
            select * 
            from tbl_feed f
                left join tbl_feed_img i on f.id = i.feedid
            where  
                userid = :userId
        `;

        //console.log(userId);
        console.log(query);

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

        console.log(rows.length);

        res.json({
            success: true,
            list: rows
        });


    } catch (err) {
        console.error('에러 발생', err);
        res.status(500).json({
            message: "서버 에러",
            success: false
        });
    }
});




module.exports = router;