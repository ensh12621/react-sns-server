const express = require('express');
const multer = require("multer");
const fs = require("fs");
const fsPromise = require("fs/promises");
const { randomUUID } = require("crypto");
const oracledb = require("oracledb");
const jwtAuthenticationFilter = require("../middleware/jwtAuthenticationFilter");
const path = require("path");

const router = express.Router();
require('dotenv').config();

let connection;
router.setConnection = (conn) => {
    connection = conn;
}

// uploads 폴더가 없으면 생성
fs.mkdirSync("uploads/", { recursive: true });

// 파일 저장 경로 및 파일명 설정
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


router.delete("/:feedId", jwtAuthenticationFilter, async (req, res) => {

    const feedId = Number(req.params.feedId);

    // 1. 미들웨어에서 검증한 사용자 아이디 가져오기
    const userId = req.user.userId;

    if (!userId) {
        return res.status(401).json({
            success: false,
            message: "사용자 정보가 없습니다."
        });
    }

    // 2. 게시글 번호 유효성 검사
    if (!Number.isInteger(feedId) || feedId <= 0) {
        return res.status(400).json({
            success: false,
            message: "잘못된 게시글 번호입니다."
        });
    }

    try {

        // 3. 게시글 작성자 조회
        const feedResult = await connection.execute(
            `SELECT USERID
             FROM TBL_FEED
             WHERE ID = :feedId
             FOR UPDATE`,
            { feedId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        // 게시글이 존재하지 않는 경우
        if (feedResult.rows.length === 0) {

            await connection.rollback();

            return res.status(404).json({
                success: false,
                message: "게시글이 존재하지 않습니다."
            });
        }

        // 4. 본인이 작성한 게시글인지 확인
        if (feedResult.rows[0].USERID !== userId) {

            await connection.rollback();

            return res.status(403).json({
                success: false,
                message: "삭제 권한이 없습니다."
            });
        }

        // 5. 삭제할 이미지 경로 조회
        const imgResult = await connection.execute(
            `SELECT IMGPATH
             FROM TBL_FEED_IMG
             WHERE FEEDID = :feedId`,
            { feedId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        // 6. 댓글 좋아요 삭제
        await connection.execute(
            `DELETE FROM TBL_COMMENT_LIKE
             WHERE COMMENTID IN (
                 SELECT COMMENTID
                 FROM TBL_FEED_COMMENT
                 WHERE FEEDID = :feedId
             )`,
            { feedId },
            { autoCommit: false }
        );

        // 7. 댓글 삭제
        await connection.execute(
            `DELETE FROM TBL_FEED_COMMENT
             WHERE FEEDID = :feedId`,
            { feedId },
            { autoCommit: false }
        );

        // 8. 게시글 좋아요 삭제
        await connection.execute(
            `DELETE FROM TBL_FEED_LIKE
             WHERE FEEDID = :feedId`,
            { feedId },
            { autoCommit: false }
        );

        // 9. 게시글 이미지 정보 삭제
        await connection.execute(
            `DELETE FROM TBL_FEED_IMG
             WHERE FEEDID = :feedId`,
            { feedId },
            { autoCommit: false }
        );

        // 10. 게시글 삭제
        await connection.execute(
            `DELETE FROM TBL_FEED
             WHERE ID = :feedId
             AND USERID = :userId`,
            { feedId, userId },
            { autoCommit: false }
        );

        // 11. DB 작업 확정
        await connection.commit();

        // 12. 실제 이미지 파일 삭제
        for (let img of imgResult.rows) {

            if (!img.IMGPATH) {
                continue;
            }

            const filePath = path.join(
                "uploads",
                path.basename(img.IMGPATH)
            );

            await fsPromise.unlink(filePath).catch(error => {
                console.error("이미지 삭제 실패:", error);
            });
        }

        res.json({
            success: true,
            message: "게시글이 삭제되었습니다."
        });

    } catch (error) {

        console.error("게시글 삭제 오류:", error);

        await connection.rollback().catch(console.error);

        res.status(500).json({
            success: false,
            message: "게시글 삭제 중 오류가 발생했습니다."
        });
    }
});


router.post("/bookmark", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;
    const feedId = Number(req.body.feedId);

    if (!Number.isInteger(feedId) || feedId <= 0) {
        return res.status(400).json({
            success: false,
            message: "잘못된 게시글 번호입니다."
        });
    }

    try {

        await connection.execute(
            `INSERT INTO TBL_FEED_BOOKMARK
                (BOOKMARK_ID, FEEDID, USERID)
             VALUES
                (FEED_BOOKMARK_SEQ.NEXTVAL, :feedId, :userId)`,
            { feedId, userId },
            { autoCommit: true }
        );

        res.json({
            success: true,
            bookmarked: true,
            message: "북마크에 저장되었습니다."
        });

    } catch (error) {

        // 이미 저장한 게시글인 경우
        if (error.errorNum === 1) {
            return res.json({
                success: true,
                bookmarked: true,
                message: "이미 저장된 게시글입니다."
            });
        }

        console.error("북마크 등록 오류:", error);

        res.status(500).json({
            success: false,
            message: "북마크 등록에 실패했습니다."
        });
    }
});


router.delete("/bookmark/:feedId", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;
    const feedId = Number(req.params.feedId);

    if (!Number.isInteger(feedId) || feedId <= 0) {
        return res.status(400).json({
            success: false,
            message: "잘못된 게시글 번호입니다."
        });
    }

    try {

        await connection.execute(
            `DELETE FROM TBL_FEED_BOOKMARK
             WHERE FEEDID = :feedId
             AND USERID = :userId`,
            { feedId, userId },
            { autoCommit: true }
        );

        res.json({
            success: true,
            bookmarked: false,
            message: "북마크가 해제되었습니다."
        });

    } catch (error) {

        console.error("북마크 삭제 오류:", error);

        res.status(500).json({
            success: false,
            message: "북마크 해제에 실패했습니다."
        });
    }
});


// 댓글 목록 조회
router.get("/comment", async (req, res) => {

    const { feedId, userId } = req.query;

    try {

        const query = `
            SELECT
                C.*,
                U.PROFILE_IMG,
                U.NICKNAME,
                DECODE(L.COMMENTID, NULL, 0, 1) AS SELECTED,
                NVL(T.LIKECNT, 0) AS LIKECNT

            FROM TBL_FEED_COMMENT C

            LEFT JOIN TBL_USER U
                ON C.USERID = U.USERID

            LEFT JOIN TBL_COMMENT_LIKE L
                ON C.COMMENTID = L.COMMENTID
                AND L.USERID = :userId

            LEFT JOIN (
                SELECT
                    COMMENTID,
                    COUNT(*) AS LIKECNT
                FROM TBL_COMMENT_LIKE
                GROUP BY COMMENTID
            ) T
                ON C.COMMENTID = T.COMMENTID

            WHERE C.FEEDID = :feedId

            ORDER BY C.COMMENTID ASC
        `;

        const result = await connection.execute(
            query,
            {
                userId: userId,
                feedId: Number(feedId)
            },
            {
                outFormat: oracledb.OUT_FORMAT_OBJECT
            }
        );

        res.json({
            success: true,
            commentList: result.rows
        });

    } catch (error) {

        console.error("댓글 목록 조회 오류:", error);

        res.status(500).json({
            message: "서버 에러 발생!",
            success: false
        });

    }

});






router.post("/comment", async (req, res) => {
    const { feedId, userId, content } = req.body;
    // console.log(feedId, userId, comment);
    try {

        await connection.execute(
            `INSERT INTO TBL_FEED_COMMENT VALUES(FEED_COMMENT_SEQ.NEXTVAL, :feedId, :userId, :content, SYSDATE)`,
            [feedId, userId, content],
            { autoCommit: true }
        );

        res.json({
            message: "등록되었습니다.",
            success: true
        });
    } catch (error) {
        console.error('에러 발생!', error);
        res.status(500).json({
            message: "서버 에러 발생!",
            success: false
        });
    }
});

router.post("/comment/like", async (req, res) => {
    const { commentId, userId, kind } = req.body;
    try {
        let query = "";
        if (kind == "I") {
            query = `
                INSERT INTO TBL_COMMENT_LIKE VALUES(${commentId}, '${userId}', SYSDATE)
            `;
        } else {
            query = `
                DELETE FROM TBL_COMMENT_LIKE WHERE COMMENTID = ${commentId} AND USERID = '${userId}'
            `;
        }


        await connection.execute(
            query,
            [],
            { autoCommit: true }
        );

        res.json({
            message: "성공",
            success: true
        });
    } catch (error) {
        console.error('에러 발생!', error);
        res.status(500).json({
            message: "서버 에러 발생!",
            success: false
        });
    }
});


router.post("/like", async (req, res) => {
    const { feedId, userId, kind } = req.body;
    try {
        let query = "";
        if (kind == "I") {
            query = `
                INSERT INTO TBL_FEED_LIKE(FEEDID, USERID, CDATETIME) VALUES(${feedId}, '${userId}', SYSDATE)
            `;
        } else {
            query = `
                DELETE FROM TBL_FEED_LIKE WHERE FEEDID = ${feedId} AND USERID = '${userId}'
            `;
        }

        //console.log(query);

        const result = await connection.execute(
            query,
            [],
            { autoCommit: true }
        );

        //console.log(result)

        res.json({
            message: "성공",
            success: true
        });
    } catch (error) {
        console.error('에러 발생!', error);
        res.status(500).json({
            message: "서버 에러 발생!",
            success: false
        });
    }
});

router.post("/register", upload.array("file"), async (req, res) => {
    const { title, content, userId, lat, lng, addr, roadAddr } = req.body;
    const rating = Number(req.body.rating);
    const category = Number(req.body.category);

    const files = req.files || [];
    //console.log('test..');
    //console.log(category, title, content, userId, lat, lng);


    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {

        // 이미 업로드된 이미지 삭제
        for (let file of files) {
            await fsPromise.unlink(file.path).catch(console.error);
        }

        return res.status(400).json({
            success: false,
            message: "올바른 별점을 선택해주세요."
        });
    }

    if (!Number.isInteger(category) || category <= 0) {

        for (let file of files) {
            await fsPromise.unlink(file.path).catch(console.error);
        }

        return res.status(400).json({
            success: false,
            message: "올바른 카테고리를 선택해주세요."
        });
    }

    try {


        // // 1. 피드 등록
        const result = await connection.execute(
            `INSERT INTO TBL_FEED(ID, USERID, TITLE, CONTENT, LAT, LNG, ROAD_ADDR, ADDR, RATING, CATE_ID)
             VALUES(FEED_SEQ.NEXTVAL, :userId, :title, :content, :lat, :lng, :roadAddr, :addr, :rating, :category)
             RETURNING ID INTO :feedId`,
            {
                userId, title, content, lat, lng, roadAddr, addr, rating, category,
                feedId: {
                    dir: oracledb.BIND_OUT,
                    type: oracledb.NUMBER
                }
            },
            { autoCommit: false }
        );

        // // 2. 방금 등록한 피드의 PK 가져오기
        const feedId = result.outBinds.feedId[0];

        // // 3. 업로드된 파일 정보를 하나씩 DB에 저장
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

        // // 4. 모든 INSERT가 성공하면 COMMIT
        await connection.commit();

        res.json({
            message: "추가되었습니다.",
            success: true,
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


// 주변 맛집 게시물 조회
router.get("/nearby", async (req, res) => {

    try {

        const lat = Number(req.query.lat);
        const lng = Number(req.query.lng);
        const radius = Number(req.query.radius ?? 1);

        // 위치 정보 유효성 검사
        if (
            !req.query.lat?.trim() ||
            !req.query.lng?.trim() ||
            !Number.isFinite(lat) ||
            !Number.isFinite(lng) ||
            !Number.isFinite(radius) ||
            lat < -90 ||
            lat > 90 ||
            lng < -180 ||
            lng > 180 ||
            radius <= 0 ||
            radius > 20
        ) {

            return res.status(400).json({
                success: false,
                message: "잘못된 위치 정보입니다."
            });

        }

        const query = `
            SELECT *
            FROM (
                SELECT
                    F.*,

                    C.CATE_LABEL,

                    U.PROFILE_IMG,

                    U.NICKNAME,

                    (
                        SELECT MIN(I.IMGPATH)
                        KEEP (
                            DENSE_RANK FIRST
                            ORDER BY I.IMGNO
                        )
                        FROM TBL_FEED_IMG I
                        WHERE I.FEEDID = F.ID
                    ) AS FEED_IMG,

                    6371 * 2 * ASIN(
                        SQRT(
                            LEAST(
                                1,
                                POWER(
                                    SIN(
                                        (F.LAT - :lat)
                                        * ACOS(-1) / 360
                                    ),
                                    2
                                )
                                +
                                COS(:lat * ACOS(-1) / 180)
                                * COS(F.LAT * ACOS(-1) / 180)
                                * POWER(
                                    SIN(
                                        (F.LNG - :lng)
                                        * ACOS(-1) / 360
                                    ),
                                    2
                                )
                            )
                        )
                    ) AS DISTANCE

                FROM TBL_FEED F

                LEFT JOIN TBL_CATEGORY C
                    ON F.CATE_ID = C.CATE_ID

                LEFT JOIN TBL_USER U
                    ON F.USERID = U.USERID

                WHERE F.LAT IS NOT NULL
                  AND F.LNG IS NOT NULL
            )

            WHERE DISTANCE <= :radius

            ORDER BY DISTANCE ASC
        `;

        const result = await connection.execute(
            query,
            {
                lat: lat,
                lng: lng,
                radius: radius
            },
            {
                outFormat: oracledb.OUT_FORMAT_OBJECT
            }
        );

        res.json({
            success: true,
            feedList: result.rows,
            count: result.rows.length
        });

    } catch (err) {

        console.error("주변 맛집 조회 오류:", err);

        res.status(500).json({
            success: false,
            message: "주변 맛집 조회 로드 실패"
        });

    }

});

router.post("/retrieve-like", async (req, res) => {
    const { feedId, userId } = req.body;
    try {
        const query = `
            select
                COUNT(*) as cnt
            from
                TBL_FEED_LIKE L
                join TBL_FEED F ON F.ID = L.FEEDID
            WHERE   
                L.USERID = '${userId}' AND FEEDID = ${feedId}
        `;

        //console.log(query);

        const result = await connection.execute(
            query,
            [],
            { autoCommit: true }
        );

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

        //console.log(rows[0].CNT);

        res.json({
            success: true,
            liked: rows[0].CNT > 0
        });

    } catch (error) {
        console.error('에러 발생!', error);
        res.status(500).json({
            message: "서버 에러 발생!",
            success: false
        });
    }
});


router.get("/category", async (req, res) => {
    try {
        const result = await connection.execute(`SELECT CATE_ID, CATE_LABEL FROM TBL_CATEGORY`);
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
            success: true,
            cateList: rows
        });

    } catch (err) {
        console.error('에러 발생!', error);
        res.status(500).json({
            message: "서버 에러 발생!",
            success: false
        });
    }
});

router.get("/load-fav-count-feed/:feedId", async (req, res) => {
    const { feedId } = req.params;
    try {
        const query = `
            select
                count(*) as CNT
            from
                tbl_feed_like l
            where
                feedid = :feedId
        `;

        const result = await connection.execute(
            query,
            { feedId: Number(feedId) },
        );

        //console.log(query);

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
            success: true,
            cnt: rows[0].CNT
        });

    } catch (error) {
        console.error('에러 발생!', error);
        res.status(500).json({
            message: "서버 에러 발생!",
            success: false
        });
    }
});

// comment end



router.get("/bookmark", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;

    try {

        const result = await connection.execute(
            `SELECT FEEDID
             FROM TBL_FEED_BOOKMARK
             WHERE USERID = :userId
             ORDER BY CDATETIME DESC`,
            { userId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        res.json({
            success: true,
            bookmarkList: result.rows
        });

    } catch (error) {

        console.error("북마크 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "북마크 조회에 실패했습니다."
        });
    }
});


router.get("/:userId", async (req, res) => {
    const { userId } = req.params;
    const query = `
        SELECT F.*, I.*, C.CATE_LABEL, U.PROFILE_IMG
        FROM TBL_FEED F
        INNER JOIN TBL_FEED_IMG I ON F.ID = I.FEEDID
        LEFT JOIN TBL_CATEGORY C ON F.CATE_ID = C.CATE_ID
        LEFT JOIN TBL_USER U ON F.USERID = U.USERID
        ORDER BY F.ID DESC
    `;
    // WHERE USERID = '${userId}'
    try {
        let result = await connection.execute(query);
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
            list: rows,
            message: "조회 성공!",
            success: true
        });


    } catch (error) {
        console.error("에러 발생! ", error);
        res.status(500).json({
            message: "서버 에러!",
            success: false
        });
    }
})


// ========================================
// 특정 사용자의 피드 목록 조회
// ========================================

// ========================================
// 특정 사용자의 피드 목록 조회
// ========================================

router.get("/user/:userId", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.params.userId;

    try {

        const result = await connection.execute(
            `SELECT
                F.*,
                C.CATE_LABEL,
                U.PROFILE_IMG,
                (
                    SELECT MIN(I.IMGPATH)
                        KEEP (DENSE_RANK FIRST ORDER BY I.IMGNO)
                    FROM TBL_FEED_IMG I
                    WHERE I.FEEDID = F.ID
                ) AS FEED_IMG

             FROM TBL_FEED F

             LEFT JOIN TBL_CATEGORY C
                ON F.CATE_ID = C.CATE_ID

             LEFT JOIN TBL_USER U
                ON F.USERID = U.USERID

             WHERE F.USERID = :userId

             ORDER BY F.ID DESC`,

            { userId },

            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        res.json({
            success: true,
            feedList: result.rows
        });

    } catch (error) {

        console.error("사용자 피드 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "피드 조회에 실패했습니다."
        });

    }

});


module.exports = router;