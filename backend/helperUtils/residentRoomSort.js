/** Numeric room order for resident lists: 2 before 10, 12A after 12. Empty rooms last. */

const trimmedRoom = (roomField) => ({
  $trim: { input: { $ifNull: [`$${roomField}`, ""] } },
});

const roomSortFieldsStage = (roomField = "roomNumber") => ({
  $addFields: {
    _roomEmpty: {
      $cond: [{ $eq: [trimmedRoom(roomField), ""] }, 1, 0],
    },
    _roomFloor: {
      $convert: {
        input: {
          $let: {
            vars: {
              found: {
                $regexFind: {
                  input: { $toUpper: trimmedRoom(roomField) },
                  regex: /^\D*(\d+)/,
                },
              },
            },
            in: { $arrayElemAt: ["$$found.captures", 0] },
          },
        },
        to: "int",
        onError: 0,
        onNull: 0,
      },
    },
    _roomSuffix: {
      $let: {
        vars: { raw: { $toUpper: trimmedRoom(roomField) } },
        in: {
          $let: {
            vars: {
              found: {
                $regexFind: { input: "$$raw", regex: /^\D*\d+(.*)$/ },
              },
            },
            in: {
              $ifNull: [{ $arrayElemAt: ["$$found.captures", 0] }, "$$raw"],
            },
          },
        },
      },
    },
  },
});

const ROOM_SORT_TEMP_FIELDS = ["_roomEmpty", "_roomFloor", "_roomSuffix"];

const roomSortSpec = ({
  dir = 1,
  nameField = "name",
  idField = "_id",
} = {}) => ({
  _roomEmpty: 1,
  _roomFloor: dir,
  _roomSuffix: dir,
  [nameField]: 1,
  [idField]: 1,
});

const roomSortStages = ({
  roomField = "roomNumber",
  nameField = "name",
  idField = "_id",
  dir = 1,
} = {}) => [
  roomSortFieldsStage(roomField),
  { $sort: roomSortSpec({ dir, nameField, idField }) },
];

module.exports = {
  roomSortFieldsStage,
  roomSortSpec,
  roomSortStages,
  ROOM_SORT_TEMP_FIELDS,
};
