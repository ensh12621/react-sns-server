const express = require('express');
const bcrypt = require("bcrypt");
const router = express.Router();
const jwt = require('jsonwebtoken');
//const jwtAuthenticationFiilter = require('../middleware/jwtAuthenticationFIlter');
require('dotenv').config();

let connection;
router.setConnection = (conn) => {
    connection = conn;
}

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

router.get("/:userId", async (req, res) => {
    const { userId } = req.params;
    const query = `
            select
                u.userid, u.name, follower, following, intro, nvl(a.cnt,0) as cnt
            from
                tbl_user u
                left join (
                    select userid, count(*) as cnt
                    from tbl_feed
                    group by userid
                ) a on u.userid = a.userid
            where   
                u.userid = :userId
    `;

    try {
        const result = await connection.execute(query, [userId]);
        const columnNames = result.metaData.map(column => column.name);
        console.log(result);

        const rows = result.rows.map(row => {
            // 각 행의 데이터를 컬럼명에 맞게 매핑하여 JSON 객체로 변환
            const obj = {};
            columnNames.forEach((columnName, index) => {
                obj[columnName] = row[index];
            });
            return obj;
        });

        res.json({
            info: rows[0],
            success: true
        });

    } catch (error) {
        console.error('Error executing query', error);
        res.status(500).send('Error executing query');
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

module.exports = router;