const jwt = require('jsonwebtoken');
require("dotenv").config();

const jwtAuthenticationFilter = (req, res, next) => {

    // 1. 헤더에서 토큰 꺼내기
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    // 2. 토큰 존재 여부 확인
    if (!token) {
        return res.status(401).json({
            success: false,
            message: "로그인 후 이용해주세요."
        });
    }

    // 3. JWT 검증
    jwt.verify(token, process.env.JWT_KEY, (err, user) => {

        if (err) {
            return res.status(401).json({
                success: false,
                message: "토큰이 유효하지 않습니다."
            });
        }

        // 검증된 사용자 정보 저장
        req.user = user;

        // 4. 다음 라우터 실행
        next();
    });
};

module.exports = jwtAuthenticationFilter;