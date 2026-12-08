const ExcelJS = require('exceljs');

const DAY_NAMES = {
    mon: 'Monday',
    monday: 'Monday',
    tue: 'Tuesday',
    tues: 'Tuesday',
    tuesday: 'Tuesday',
    wed: 'Wednesday',
    wednesday: 'Wednesday',
    thu: 'Thursday',
    thur: 'Thursday',
    thurs: 'Thursday',
    thursday: 'Thursday',
    fri: 'Friday',
    friday: 'Friday',
    sat: 'Saturday',
    saturday: 'Saturday'
};

function getCellText(value) {
    if (typeof value === 'string') return value.trim();
    if (!value || typeof value !== 'object') return '';
    if (Array.isArray(value.richText)) {
        return value.richText.map(part => part.text || '').join('').trim();
    }
    if (typeof value.text === 'string') return value.text.trim();
    if (value.result !== undefined) return getCellText(value.result);
    return '';
}

function parseDay(value) {
    const text = getCellText(value).toLowerCase().replace(/[^a-z]/g, '');
    return DAY_NAMES[text] || null;
}

function parseTime(value) {
    if (value instanceof Date) {
        return {
            minutes: value.getUTCHours() * 60 + value.getUTCMinutes(),
            hasMeridiem: true
        };
    }
    if (typeof value === 'number') {
        if (value < 0 || value >= 1) return null;
        return {
            minutes: Math.round(value * 24 * 60) % (24 * 60),
            hasMeridiem: true
        };
    }
    if (typeof value !== 'string') return null;

    const match = value.trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
    if (!match) return null;

    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const meridiem = match[3] && match[3].toUpperCase();
    if (minutes > 59) return null;

    if (meridiem) {
        if (hours < 1 || hours > 12) return null;
        hours = (hours % 12) + (meridiem === 'PM' ? 12 : 0);
    } else if (hours > 23) {
        return null;
    }

    return {
        minutes: hours * 60 + minutes,
        hasMeridiem: Boolean(meridiem)
    };
}

function formatTime(minutes) {
    const hours = Math.floor(minutes / 60) % 24;
    const remainder = minutes % 60;
    return `${String(hours).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

function findDayHeaders(worksheet) {
    let bestMatch = { row: 0, columns: new Map() };
    const maxRows = Math.min(worksheet.rowCount, 30);
    const maxColumns = Math.min(worksheet.columnCount, 20);

    for (let row = 1; row <= maxRows; row += 1) {
        const columns = new Map();
        for (let column = 1; column <= maxColumns; column += 1) {
            const day = parseDay(worksheet.getCell(row, column).value);
            if (day) columns.set(column, day);
        }
        if (columns.size > bestMatch.columns.size) {
            bestMatch = { row, columns };
        }
    }

    return bestMatch.columns.size >= 3 ? bestMatch : null;
}

function getMergedRanges(worksheet) {
    const rangesByStart = new Map();
    const mergedRanges = worksheet.model && worksheet.model.merges
        ? worksheet.model.merges
        : [];

    mergedRanges.forEach(reference => {
        const parts = reference.split(':');
        if (parts.length !== 2) return;
        const start = worksheet.getCell(parts[0]);
        const end = worksheet.getCell(parts[1]);
        rangesByStart.set(start.address, {
            startRow: start.row,
            endRow: end.row
        });
    });

    return rangesByStart;
}

function getTimeRows(worksheet, headerRow) {
    const timeRows = new Map();
    let previousTime = null;

    for (let row = headerRow + 1; row <= worksheet.rowCount; row += 1) {
        const parsed = parseTime(worksheet.getCell(row, 1).value);
        if (!parsed) continue;

        let minutes = parsed.minutes;
        if (!parsed.hasMeridiem && previousTime !== null) {
            while (minutes < previousTime) minutes += 12 * 60;
        }
        timeRows.set(row, minutes);
        previousTime = minutes;
    }

    return timeRows;
}

function normalizeScheduleText(value) {
    return getCellText(value)
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .join('\n');
}

function addYearsFromText(text, years, includeSingleYear) {
    const rangePattern = /\b((?:19|20|21)\d{2})\s*[-–—/]\s*((?:(?:19|20|21)?\d{2}))\b/g;
    let hasRange = false;
    let match;
    while ((match = rangePattern.exec(text)) !== null) {
        const startYear = Number(match[1]);
        const endText = match[2];
        let endYear = endText.length === 2
            ? Math.floor(startYear / 100) * 100 + Number(endText)
            : Number(endText);
        if (endYear < startYear && endText.length === 2) endYear += 100;
        if (endYear < startYear || endYear - startYear > 1) {
            throw new Error('The workbook contains an invalid academic-year range.');
        }
        for (let year = startYear; year <= endYear; year += 1) {
            years.add(year);
        }
        hasRange = true;
    }

    if (!hasRange && includeSingleYear) {
        const singleYearPattern = /\b(?:19|20|21)\d{2}\b/g;
        while ((match = singleYearPattern.exec(text)) !== null) {
            years.add(Number(match[0]));
        }
    }
}

function extractScheduleYears(worksheet) {
    const years = new Set();
    const maxRows = Math.min(worksheet.rowCount, 300);
    const maxColumns = Math.min(worksheet.columnCount, 20);
    const yearLabelPattern = /\b(?:academic\s+)?year\b|\bA\.?\s*Y\.?\b/i;

    for (let row = 1; row <= maxRows; row += 1) {
        for (let column = 1; column <= maxColumns; column += 1) {
            const cell = worksheet.getCell(row, column);
            const text = getCellText(cell.value);
            const previousText = column > 1
                ? getCellText(worksheet.getCell(row, column - 1).value)
                : '';
            const hasYearContext = yearLabelPattern.test(text) || yearLabelPattern.test(previousText);

            addYearsFromText(text, years, hasYearContext);
            if (
                hasYearContext &&
                typeof cell.value === 'number' &&
                Number.isInteger(cell.value) &&
                cell.value >= 1900 &&
                cell.value <= 2199
            ) {
                years.add(cell.value);
            }
            if (hasYearContext && cell.value instanceof Date) {
                years.add(cell.value.getUTCFullYear());
            }
        }
    }

    return Array.from(years).sort((left, right) => left - right);
}

function parseWorksheet(worksheet) {
    const header = findDayHeaders(worksheet);
    if (!header) return null;

    const mergedRanges = getMergedRanges(worksheet);
    const timeRows = getTimeRows(worksheet, header.row);
    const schedules = [];

    header.columns.forEach((day, column) => {
        for (let row = header.row + 1; row <= worksheet.rowCount; row += 1) {
            const cell = worksheet.getCell(row, column);
            if (cell.isMerged && cell.master.address !== cell.address) continue;

            const scheduleText = normalizeScheduleText(cell.value);
            if (!/\(\s*async\s*\)/i.test(scheduleText)) continue;

            const range = mergedRanges.get(cell.address);
            const endRow = range ? range.endRow : row;
            const startTime = timeRows.get(row);
            const parsedEndTime = parseTime(worksheet.getCell(endRow, 2).value);
            let endTime = parsedEndTime
                ? parsedEndTime.minutes
                : timeRows.get(endRow + 1);

            if (parsedEndTime && !parsedEndTime.hasMeridiem) {
                const lastRowStart = timeRows.get(endRow);
                while (lastRowStart !== undefined && endTime <= lastRowStart) {
                    endTime += 12 * 60;
                }
            }

            if (startTime === undefined || endTime === undefined || endTime <= startTime) {
                throw new Error(`Could not determine the time range for the async schedule on ${day}.`);
            }

            schedules.push({
                dayOfWeek: day,
                startTime: formatTime(startTime),
                endTime: formatTime(endTime),
                scheduleText
            });
        }
    });

    return schedules;
}

async function parseAsyncScheduleWorkbook(buffer) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer);

    if (!workbook.worksheets.length || workbook.worksheets.length > 5) {
        throw new Error('The workbook must contain between one and five worksheets.');
    }

    let foundScheduleSheet = false;
    const parsedSheets = [];
    const workbookYears = new Set();

    for (const worksheet of workbook.worksheets) {
        if (worksheet.rowCount > 300 || worksheet.columnCount > 20) {
            throw new Error('The schedule worksheet is larger than the supported timetable.');
        }
        const scheduleYears = extractScheduleYears(worksheet);
        scheduleYears.forEach(year => workbookYears.add(year));
        const parsed = parseWorksheet(worksheet);
        if (parsed) {
            foundScheduleSheet = true;
            parsedSheets.push({ schedules: parsed, scheduleYears });
        }
    }

    if (!foundScheduleSheet) {
        throw new Error('No weekly timetable with weekday headings was found.');
    }
    const schedules = parsedSheets.flatMap(sheet => {
        const scheduleYears = sheet.scheduleYears.length
            ? sheet.scheduleYears
            : Array.from(workbookYears).sort((left, right) => left - right);
        return sheet.schedules.map(schedule => ({
            ...schedule,
            scheduleYears
        }));
    });

    if (schedules.length > 200) {
        throw new Error('The workbook contains too many async schedule entries.');
    }

    const seen = new Set();
    return schedules.filter(schedule => {
        const key = `${schedule.scheduleYears.join(',')}|${schedule.dayOfWeek}|${schedule.startTime}|${schedule.endTime}|${schedule.scheduleText}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    }).sort((left, right) => {
        const dayOrder = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        return dayOrder.indexOf(left.dayOfWeek) - dayOrder.indexOf(right.dayOfWeek)
            || left.startTime.localeCompare(right.startTime);
    });
}

module.exports = { parseAsyncScheduleWorkbook };
