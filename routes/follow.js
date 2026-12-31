const express = require("express");
const oracledb = require("oracledb");
require('dotenv').config();

const router = express.Router();



const jwtAuthenticationFilter = require(
    "../middleware/jwtAuthenticationFilter"
);

let connection;
router.setConnection = (conn) => {
    connection = conn;
}



// ========================================
// 1. 팔로우 등록
// ========================================

router.post("/", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;
    const { targetUserId } = req.body;

    // let connection;

    if (!userId || typeof targetUserId !== "string"
        || !targetUserId.trim()) {

        return res.status(400).json({
            success: false,
            message: "사용자 정보가 올바르지 않습니다."
        });
    }

    if (userId === targetUserId) {

        return res.status(400).json({
            success: false,
            message: "자기 자신은 팔로우할 수 없습니다."
        });
    }

    try {

        // connection = await oracledb.getConnection();

        // 1. 팔로우 관계 저장
        await connection.execute(
            `INSERT INTO TBL_FOLLOW (
                FOLLOW_ID,
                FOLLOWER_ID,
                FOLLOWING_ID
             )
             VALUES (
                FOLLOW_SEQ.NEXTVAL,
                :userId,
                :targetUserId
             )`,
            { userId, targetUserId },
            { autoCommit: false }
        );


        // 2. 내 팔로잉 수 증가
        await connection.execute(
            `UPDATE TBL_USER
             SET FOLLOWING = NVL(FOLLOWING, 0) + 1
             WHERE USERID = :userId`,
            { userId },
            { autoCommit: false }
        );


        // 3. 상대방 팔로워 수 증가
        await connection.execute(
            `UPDATE TBL_USER
             SET FOLLOWER = NVL(FOLLOWER, 0) + 1
             WHERE USERID = :targetUserId`,
            { targetUserId },
            { autoCommit: false }
        );


        // 4. 모든 SQL 성공 시 COMMIT
        await connection.commit();

        res.json({
            success: true,
            following: true,
            message: "팔로우했습니다."
        });

    } catch (error) {

        if (connection) {
            await connection.rollback().catch(console.error);
        }

        // 중복 팔로우
        if (error.errorNum === 1) {

            return res.json({
                success: true,
                following: true,
                message: "이미 팔로우한 사용자입니다."
            });
        }

        // 존재하지 않는 회원
        if (error.errorNum === 2291) {

            return res.status(404).json({
                success: false,
                message: "존재하지 않는 사용자입니다."
            });
        }

        console.error("팔로우 등록 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로우 등록에 실패했습니다."
        });

    } 

});


// ========================================
// 2. 팔로우 취소
// ========================================

router.delete("/:targetUserId", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;
    const targetUserId = req.params.targetUserId;

    // let connection;

    try {

        // connection = await oracledb.getConnection();

        // 1. 팔로우 관계 삭제
        const result = await connection.execute(
            `DELETE FROM TBL_FOLLOW
             WHERE FOLLOWER_ID = :userId
             AND FOLLOWING_ID = :targetUserId`,
            { userId, targetUserId },
            { autoCommit: false }
        );


        // 삭제된 데이터가 없으면 인원수 변경하지 않음
        if (result.rowsAffected === 0) {

            await connection.rollback();

            return res.json({
                success: true,
                following: false,
                message: "이미 팔로우가 해제되었습니다."
            });
        }


        // 2. 내 팔로잉 수 감소
        await connection.execute(
            `UPDATE TBL_USER
             SET FOLLOWING =
                GREATEST(NVL(FOLLOWING, 0) - 1, 0)
             WHERE USERID = :userId`,
            { userId },
            { autoCommit: false }
        );


        // 3. 상대방 팔로워 수 감소
        await connection.execute(
            `UPDATE TBL_USER
             SET FOLLOWER =
                GREATEST(NVL(FOLLOWER, 0) - 1, 0)
             WHERE USERID = :targetUserId`,
            { targetUserId },
            { autoCommit: false }
        );


        await connection.commit();

        res.json({
            success: true,
            following: false,
            message: "팔로우를 취소했습니다."
        });

    } catch (error) {

        if (connection) {
            await connection.rollback().catch(console.error);
        }

        console.error("팔로우 취소 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로우 취소에 실패했습니다."
        });

    }
    

});


// ========================================
// 3. 팔로잉 목록 조회
// ========================================

router.get("/following", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;

    // let connection;

    try {

        // connection = await oracledb.getConnection();

        const result = await connection.execute(
            `SELECT
                F.FOLLOWING_ID,
                U.USERID,
                U.NAME,
                U.NICKNAME,
                U.INTRO,
                U.FOLLOWER,
                U.FOLLOWING,
                F.CDATETIME
             FROM TBL_FOLLOW F
             INNER JOIN TBL_USER U
                ON F.FOLLOWING_ID = U.USERID
             WHERE F.FOLLOWER_ID = :userId
             ORDER BY F.CDATETIME DESC`,
            { userId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        res.json({
            success: true,
            followingList: result.rows
        });

    } catch (error) {

        console.error("팔로잉 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로잉 조회에 실패했습니다."
        });

    }

});


// ========================================
// 4. 팔로워 목록 조회
// ========================================

router.get("/followers", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;

    // let connection;

    try {

        // connection = await oracledb.getConnection();

        const result = await connection.execute(
            `SELECT
                F.FOLLOWER_ID,
                U.USERID,
                U.NAME,
                U.NICKNAME,
                U.INTRO,
                U.FOLLOWER,
                U.FOLLOWING,
                F.CDATETIME
             FROM TBL_FOLLOW F
             INNER JOIN TBL_USER U
                ON F.FOLLOWER_ID = U.USERID
             WHERE F.FOLLOWING_ID = :userId
             ORDER BY F.CDATETIME DESC`,
            { userId },
            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        res.json({
            success: true,
            followerList: result.rows
        });

    } catch (error) {

        console.error("팔로워 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로워 조회에 실패했습니다."
        });

    }

});


// ========================================
// 5. 팔로워 및 팔로잉 수 조회
// ========================================

router.get("/count", jwtAuthenticationFilter, async (req, res) => {

    const userId = req.user.userId;

    // let connection;

    try {

        // connection = await oracledb.getConnection();

        const result = await connection.execute(
            `SELECT
                NVL(FOLLOWER, 0) AS FOLLOWER_COUNT,
                NVL(FOLLOWING, 0) AS FOLLOWING_COUNT
             FROM TBL_USER
             WHERE USERID = :userId`,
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
            followCount: result.rows[0]
        });

    } catch (error) {

        console.error("팔로우 수 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로우 수 조회에 실패했습니다."
        });

    }

});

// ========================================
// 특정 사용자 팔로우 여부 조회
// ========================================

router.get("/status/:targetUserId", jwtAuthenticationFilter, async (req, res) => {

    // 현재 로그인한 사용자 아이디
    const userId = req.user.userId;

    // 방문한 프로필의 사용자 아이디
    const targetUserId = req.params.targetUserId;

    try {

        const result = await connection.execute(
            `SELECT COUNT(*) AS CNT
             FROM TBL_FOLLOW
             WHERE FOLLOWER_ID = :userId
             AND FOLLOWING_ID = :targetUserId`,

            {
                userId: userId,
                targetUserId: targetUserId
            },

            {
                outFormat: oracledb.OUT_FORMAT_OBJECT
            }
        );

        const following = result.rows[0].CNT > 0;

        res.json({
            success: true,
            following: following
        });

    } catch (error) {

        console.error("팔로우 상태 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로우 상태 조회에 실패했습니다."
        });

    }

});


// ========================================
// 특정 사용자의 팔로워 목록 조회
// ========================================

router.get("/followers/:targetUserId", jwtAuthenticationFilter, async (req, res) => {

    // 현재 방문한 사용자의 아이디
    const targetUserId = req.params.targetUserId;

    try {

        const result = await connection.execute(
            `SELECT
                U.USERID,
                U.NICKNAME,
                U.PROFILE_IMG,
                U.INTRO,
                F.CDATETIME

             FROM TBL_FOLLOW F

             INNER JOIN TBL_USER U
                ON F.FOLLOWER_ID = U.USERID

             WHERE F.FOLLOWING_ID = :targetUserId

             ORDER BY F.CDATETIME DESC`,

            { targetUserId },

            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        res.json({
            success: true,
            followerList: result.rows
        });

    } catch (error) {

        console.error("팔로워 목록 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로워 목록 조회에 실패했습니다."
        });

    }

});


// ========================================
// 특정 사용자의 팔로잉 목록 조회
// ========================================

router.get("/following/:targetUserId", jwtAuthenticationFilter, async (req, res) => {

    // 현재 방문한 사용자의 아이디
    const targetUserId = req.params.targetUserId;

    try {

        const result = await connection.execute(
            `SELECT
                U.USERID,
                U.NICKNAME,
                U.PROFILE_IMG,
                U.INTRO,
                F.CDATETIME

             FROM TBL_FOLLOW F

             INNER JOIN TBL_USER U
                ON F.FOLLOWING_ID = U.USERID

             WHERE F.FOLLOWER_ID = :targetUserId

             ORDER BY F.CDATETIME DESC`,

            { targetUserId },

            { outFormat: oracledb.OUT_FORMAT_OBJECT }
        );

        res.json({
            success: true,
            followingList: result.rows
        });

    } catch (error) {

        console.error("팔로잉 목록 조회 오류:", error);

        res.status(500).json({
            success: false,
            message: "팔로잉 목록 조회에 실패했습니다."
        });

    }

});

module.exports = router;