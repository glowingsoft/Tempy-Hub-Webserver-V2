const multer = require("multer");

// Memory storage for multer
const storage = multer.memoryStorage(); // Store files in memory as a buffer

// Multer middleware for file upload
const uploads3Mw = multer({
  storage: storage,
  limits: { fileSize: 5 * 1024 * 1024, files: 5 }, // 5 MiB per file, max 5 files
  fileFilter: (req, file, cb) => {
    checkFileType(file, cb);
  },
}).array("files", 5);

// Function to check file type
function checkFileType(file, cb) {
  const name = file.originalname.toLowerCase();
  const allowedExt = /\.(jpe?g|png|gif|bmp|tiff|webp|pdf)$/;
  const allowedMime =
    /^(image\/(jpeg|jpg|png|gif|bmp|tiff|webp)|application\/pdf)$/i;

  if (allowedExt.test(name) && allowedMime.test(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Invalid file type. Only images and PDF are allowed."));
  }
}

module.exports = {
  uploads3Mw,
};
