# ВидеоХост

Небольшой сервис видеохостинга. Стек: Node.js (22.5+), Express, SQLite (`node:sqlite`), multer, bcryptjs.

## Запуск
```
npm install
npm start
```
Откройте http://localhost:3000. Администратор по умолчанию: `admin@example.com` / `admin123`.

## Роли
- **Гость**: смотрит список видео и сами видео, читает комментарии, регистрируется и входит.
- **Пользователь**: всё то же + загружает видео, ставит лайки/дизлайки, пишет комментарии.
- **Администратор**: видит все видео (в т.ч. ограниченные) и накладывает/снимает ограничения с причиной (раздел «Админка»).

## API
| Метод | URL | Доступ |
|---|---|---|
| POST | /api/register, /api/login, /api/logout | все |
| GET | /api/me | все |
| GET | /api/videos, /api/videos/:id | все (ограниченные видны только автору и админу) |
| POST | /api/videos (multipart: title, description, video) | пользователь |
| POST | /api/videos/:id/react `{value: 1 / -1 / 0}` | пользователь |
| POST | /api/videos/:id/comments `{text}` | пользователь |
| GET | /api/admin/videos | админ |
| PUT | /api/admin/videos/:id/restrict `{restricted, reason}` | админ |
