import * as hmUI from "@zos/ui";
import { getDeviceInfo, SCREEN_SHAPE_SQUARE } from "@zos/device";
import { Time, HeartRate, Vibrator } from "@zos/sensor";
import {
  setWakeUpRelaunch,
  setPageBrightTime,
  resetPageBrightTime,
  pauseDropWristScreenOff,
  resetDropWristScreenOff,
  pausePalmScreenOff,
  resetPalmScreenOff,
} from "@zos/display";
import {
  onGesture,
  offGesture,
  GESTURE_RIGHT,
  GESTURE_LEFT,
  onKey,
  offKey,
  KEY_BACK,
  KEY_EVENT_CLICK,
} from "@zos/interaction";
import {
  setScrollMode,
  setScrollLock,
  swipeToIndex,
  SCROLL_MODE_SWIPER,
  SCROLL_ANIMATION_NONE,
  SCROLL_ANIMATION_SMOOTH,
} from "@zos/page";
import { EasyStorageAsync } from "@silver-zepp/easy-storage";
import { BasePage } from "@zeppos/zml/base-page";

const STORAGE_FILE = "workout_state.json";
const STORAGE_KEY = "active_workout";
const MAX_BRIGHT_TIME_MS = 2147483000;

const COLORS = {
  bg: 0x000000,
  white: 0xffffff,
  label: 0xe2e4e8,
  dividerCenter: 0x8c5a24,
  dividerEdge: 0x3b240d,
  badgeBlue: 0x00b4ff,
  badgeBlueText: 0x05131a,
  startBg: 0x16d97a,
  startPress: 0x0fa35a,
  startText: 0x05131a,
  pauseBg: 0xf2a922,
  pausePress: 0xc98816,
  pauseText: 0x05131a,
  resumeBg: 0x16d97a,
  resumePress: 0x10a85d,
  stopBg: 0xe62249,
  stopPress: 0xb51838,
};

// 5 always-visible bottom bars (left -> right): Green, Blue, Yellow, Orange, Red
const HR_ZONES = [
  { start: 121, end: 139, color: 0x16d97a, badgeText: 0x05131a }, // < 100
  { start: 101, end: 119, color: 0x00b4ff, badgeText: 0x05131a }, // 100..124
  { start: 81, end: 99, color: 0xf2c922, badgeText: 0x05131a },   // 125..144
  { start: 61, end: 79, color: 0xff8024, badgeText: 0x05131a },   // 145..159
  { start: 41, end: 59, color: 0xff1c55, badgeText: 0xffffff },   // 160..180+
];

function pad2(value) {
  return value < 10 ? `0${value}` : `${value}`;
}

function formatSystemTime(timeSensor) {
  return `${pad2(timeSensor.getFormatHour())}:${pad2(timeSensor.getMinutes())}`;
}

function formatDuration(totalSeconds) {
  const secTotal = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(secTotal / 3600);
  const minutes = Math.floor((secTotal % 3600) / 60);
  const seconds = secTotal % 60;

  if (hours > 0) {
    return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  }
  return `${minutes}:${pad2(seconds)}`;
}

function getHrZoneIndex(hr) {
  if (hr < 100) return 0;
  if (hr < 125) return 1;
  if (hr < 145) return 2;
  if (hr < 160) return 3;
  return 4;
}

function createArcSegmentPoints(cx, cy, innerR, outerR, startDeg, endDeg, steps) {
  const points = [];
  for (let i = 0; i <= steps; i++) {
    const rad = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    points.push({
      x: Math.round(cx + outerR * Math.cos(rad)),
      y: Math.round(cy + outerR * Math.sin(rad)),
    });
  }
  for (let i = steps; i >= 0; i--) {
    const rad = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    points.push({
      x: Math.round(cx + innerR * Math.cos(rad)),
      y: Math.round(cy + innerR * Math.sin(rad)),
    });
  }
  return points;
}

Page(
  BasePage({
    state: {
      isActive: false,
      isPaused: false,
      workoutElapsedMs: 0,
      swRunning: false,
      swElapsedMs: 0,
      currentHr: 0,
      activeZoneIdx: 0,
      lastTickMs: 0,
      restoredFromStorage: false,
    },

    onInit() {
      this.storage = new EasyStorageAsync(STORAGE_FILE);
      if (!this.storage.isReady()) {
        this.storage.synchronize();
      }

      const saved = this.storage.getKey(STORAGE_KEY);
      if (saved && saved.isActive) {
        const now = Date.now();
        const missedMs = Math.max(0, now - (saved.snapshotMs || now));

        this.state.isActive = true;
        this.state.isPaused = Boolean(saved.isPaused);
        this.state.workoutElapsedMs =
          (saved.workoutElapsedMs || 0) + (this.state.isPaused ? 0 : missedMs);
        this.state.swRunning = Boolean(saved.swRunning);
        this.state.swElapsedMs =
          (saved.swElapsedMs || 0) + (!this.state.isPaused && this.state.swRunning ? missedMs : 0);
        this.state.currentHr = saved.lastHr || 0;
        this.state.activeZoneIdx = getHrZoneIndex(this.state.currentHr);
        this.state.lastTickMs = now;
        this.state.restoredFromStorage = true;
      }
    },

    build() {
      const { width, height, screenShape } = getDeviceInfo();
      const minDim = Math.min(width, height);
      const centerX = Math.round(width / 2);
      const centerY = Math.round(height / 2);

      if (screenShape === SCREEN_SHAPE_SQUARE) {
        hmUI.setStatusBarVisible(false);
      }

      const s = (ratio) => Math.round(minDim * ratio);
      const yOff = (ratio) => Math.round(height * ratio);

      this.screenMetrics = { width, height, minDim, centerX, centerY, s, yOff };

      // Screen 0 Background
      hmUI.createWidget(hmUI.widget.FILL_RECT, {
        x: 0,
        y: 0,
        w: width,
        h: height,
        color: COLORS.bg,
      });

      // Top clock synced with system Time sensor
      this.timeSensor = new Time();
      const clockCenterY = centerY - yOff(0.435);
      const clockH = s(0.070);
      this.clockWidget = hmUI.createWidget(hmUI.widget.TEXT, {
        x: 0,
        y: clockCenterY - Math.round(clockH / 2),
        w: width,
        h: clockH,
        text: formatSystemTime(this.timeSensor),
        text_size: s(0.052),
        color: COLORS.white,
        align_h: hmUI.align.CENTER_H,
        align_v: hmUI.align.CENTER_V,
      });

      const updateClock = () => {
        if (this.clockWidget) {
          this.clockWidget.setProperty(hmUI.prop.TEXT, formatSystemTime(this.timeSensor));
        }
      };
      this.timeSensor.onPerMinute(updateClock);
      this.timeSensor.onPhoneTimeSetting(updateClock);

      // Symmetric horizontal dividers
      const divOffset = yOff(0.112);
      const drawDivider = (y) => {
        const divW = Math.round(width * 0.52);
        const divX = centerX - Math.round(divW / 2);
        const divH = Math.max(1, s(0.004));
        const edgeW = Math.round(divW * 0.14);
        const midW = divW - edgeW * 2;

        hmUI.createWidget(hmUI.widget.FILL_RECT, {
          x: divX,
          y,
          w: edgeW,
          h: divH,
          color: COLORS.dividerEdge,
        });
        hmUI.createWidget(hmUI.widget.FILL_RECT, {
          x: divX + edgeW,
          y,
          w: midW,
          h: divH,
          color: COLORS.dividerCenter,
        });
        hmUI.createWidget(hmUI.widget.FILL_RECT, {
          x: divX + edgeW + midW,
          y,
          w: edgeW,
          h: divH,
          color: COLORS.dividerEdge,
        });
      };

      drawDivider(centerY - divOffset);
      drawDivider(centerY + divOffset);

      // Block 1: Workout duration + caption
      const blockOffset = yOff(0.244);
      const block1CenterY = centerY - blockOffset;
      const durH = s(0.145);
      const capH = s(0.055);
      const initialWorkoutText = formatDuration(this.state.workoutElapsedMs / 1000);
      this.lastWorkoutText = initialWorkoutText;
      this.lastWorkoutSize = this.getTimerTextSize(initialWorkoutText);

      this.workoutWidget = hmUI.createWidget(hmUI.widget.TEXT, {
        x: 0,
        y: block1CenterY - s(0.092) + s(0.006),
        w: width,
        h: durH,
        text: initialWorkoutText,
        text_size: this.lastWorkoutSize,
        color: COLORS.white,
        align_h: hmUI.align.CENTER_H,
        align_v: hmUI.align.CENTER_V,
      });

      hmUI.createWidget(hmUI.widget.TEXT, {
        x: 0,
        y: block1CenterY + s(0.045),
        w: width,
        h: capH,
        text: "Время тренировки",
        text_size: s(0.044),
        color: COLORS.label,
        align_h: hmUI.align.CENTER_H,
        align_v: hmUI.align.CENTER_V,
      });

      // Block 2: Heart IMG + real-time HR value
      const heartSize = s(0.068);
      const heartX = centerX - s(0.260);
      const heartY = centerY - Math.round(heartSize / 2);

      hmUI.createWidget(hmUI.widget.IMG, {
        x: heartX,
        y: heartY,
        w: heartSize,
        h: heartSize,
        src: "heart.png",
        auto_scale: true,
      });

      const hrH = s(0.175);
      const initHr = this.state.currentHr;
      const initZone = HR_ZONES[this.state.activeZoneIdx];
      this.hrWidget = hmUI.createWidget(hmUI.widget.TEXT, {
        x: 0,
        y: centerY - Math.round(hrH / 2) + s(0.008),
        w: width,
        h: hrH,
        text: initHr > 0 ? String(initHr) : "--",
        text_size: s(0.168),
        color: initZone.color,
        align_h: hmUI.align.CENTER_H,
        align_v: hmUI.align.CENTER_V,
      });

      // Block 3: Stopwatch time
      const block3CenterY = centerY + blockOffset;
      const swH = s(0.155);
      const initialSwText = formatDuration(this.state.swElapsedMs / 1000);
      this.lastSwText = initialSwText;
      this.lastSwSize = this.getTimerTextSize(initialSwText);

      this.swWidget = hmUI.createWidget(hmUI.widget.TEXT, {
        x: 0,
        y: block3CenterY - Math.round(swH / 2) + s(0.006),
        w: width,
        h: swH,
        text: initialSwText,
        text_size: this.lastSwSize,
        color: COLORS.white,
        align_h: hmUI.align.CENTER_H,
        align_v: hmUI.align.CENTER_V,
      });

      // Bottom curved HR zone gauge (all 5 bars always visible; active bar is taller & holds HR badge)
      const arcMargin = s(0.032);
      const outerR = Math.round(minDim / 2) - arcMargin;
      const thinThickness = Math.max(4, s(0.018));
      const activeThickness = s(0.082);
      const ringCX = centerX;
      const ringCY = centerY + Math.round((height - minDim) * 0.35);

      const gaugeTopY =
        ringCY + Math.floor((outerR - activeThickness) * Math.sin((41 * Math.PI) / 180)) - 2;
      const gaugeH = height - gaugeTopY;

      this.gaugeGeometry = {
        width,
        outerR,
        thinThickness,
        activeThickness,
        ringCX,
        ringCY,
        gaugeTopY,
        gaugeH,
        badgeW: s(0.11),
        badgeH: s(0.075),
      };

      this.gaugeCanvas = hmUI.createWidget(hmUI.widget.CANVAS, {
        x: 0,
        y: gaugeTopY,
        w: width,
        h: gaugeH,
      });

      this.badgeWidget = hmUI.createWidget(hmUI.widget.TEXT, {
        x: 0,
        y: 0,
        w: this.gaugeGeometry.badgeW,
        h: this.gaugeGeometry.badgeH,
        text: initHr > 0 ? String(initHr) : "--",
        text_size: s(0.044),
        color: initZone.badgeText,
        align_h: hmUI.align.CENTER_H,
        align_v: hmUI.align.CENTER_V,
      });

      this.drawnZoneIdx = -1;
      this.renderHrGauge(initHr, this.state.activeZoneIdx);

      // Screen 1 (y = height .. 2*height): Pause & Stop controls
      hmUI.createWidget(hmUI.widget.FILL_RECT, {
        x: 0,
        y: height,
        w: width,
        h: height,
        color: COLORS.bg,
      });

      const ctrlBtnW = Math.round(width * 0.66);
      const ctrlBtnH = s(0.18);
      const ctrlBtnX = centerX - Math.round(ctrlBtnW / 2);
      const ctrlBtnRadius = Math.round(ctrlBtnH / 2);

      this.ctrlBtnGeometry = {
        x: ctrlBtnX,
        pauseY: height + yOff(0.24),
        stopY: height + yOff(0.56),
        w: ctrlBtnW,
        h: ctrlBtnH,
        radius: ctrlBtnRadius,
        textSize: s(0.056),
      };

      this.renderPauseButton();

      hmUI.createWidget(hmUI.widget.BUTTON, {
        x: ctrlBtnX,
        y: this.ctrlBtnGeometry.stopY,
        w: ctrlBtnW,
        h: ctrlBtnH,
        radius: ctrlBtnRadius,
        normal_color: COLORS.stopBg,
        press_color: COLORS.stopPress,
        color: COLORS.white,
        text: "Стоп",
        text_size: this.ctrlBtnGeometry.textSize,
        click_func: () => {
          if (!this.state.isActive) return;
          this.playHaptic("single");
          this.stopWorkout();
        },
      });

      if (this.state.restoredFromStorage) {
        this.activateSession();
      } else {
        this.renderTouchOverlays();
        this.showStartOverlay();
      }
    },

    attachTouchAreaEvents(widget, { onTap, onLongPress }) {
      let downX = 0;
      let downY = 0;
      let downAt = 0;
      let moved = false;
      let active = false;

      widget.addEventListener(hmUI.event.CLICK_DOWN, (info) => {
        downX = info.x;
        downY = info.y;
        downAt = Date.now();
        moved = false;
        active = true;
      });

      widget.addEventListener(hmUI.event.MOVE, (info) => {
        if (!active) return;
        if (Math.abs(info.x - downX) > 12 || Math.abs(info.y - downY) > 12) {
          moved = true;
        }
      });

      widget.addEventListener(hmUI.event.MOVE_OUT, () => {
        moved = true;
        active = false;
      });

      widget.addEventListener(hmUI.event.CLICK_UP, () => {
        if (!active) return;
        active = false;
        if (moved) return;

        if (onLongPress && Date.now() - downAt >= 600) {
          onLongPress();
        } else if (onTap) {
          onTap();
        }
      });
    },

    renderTouchOverlays() {
      const { width, height, s } = this.screenMetrics;

      if (this.leftTouchWidget !== undefined && this.leftTouchWidget !== null) {
        hmUI.deleteWidget(this.leftTouchWidget);
        this.leftTouchWidget = null;
      }
      if (this.rightTouchWidget !== undefined && this.rightTouchWidget !== null) {
        hmUI.deleteWidget(this.rightTouchWidget);
        this.rightTouchWidget = null;
      }

      const touchGap = s(0.06);
      const touchW = Math.floor((width - touchGap) / 2);

      // Render last on top of all Screen 0 widgets (full height from edges with small center gap)
      this.leftTouchWidget = hmUI.createWidget(hmUI.widget.IMG, {
        x: 0,
        y: 0,
        w: touchW,
        h: height,
        src: "touch_area.png",
        auto_scale: true,
        auto_scale_obj_fit: true,
      });

      this.attachTouchAreaEvents(this.leftTouchWidget, {
        onTap: () => {
          if (!this.state.isActive || this.state.isPaused) return;
          this.playHaptic("double");
          this.pauseOrResetStopwatch();
        },
        onLongPress: () => {
          if (!this.state.isActive || this.state.isPaused) return;
          this.playHaptic("double");
          this.resetStopwatch();
        },
      });

      this.rightTouchWidget = hmUI.createWidget(hmUI.widget.IMG, {
        x: width - touchW,
        y: 0,
        w: touchW,
        h: height,
        src: "touch_area.png",
        auto_scale: true,
        auto_scale_obj_fit: true,
      });

      this.attachTouchAreaEvents(this.rightTouchWidget, {
        onTap: () => {
          if (!this.state.isActive || this.state.isPaused) return;
          this.playHaptic("double");
          this.restartStopwatch();
        },
      });
    },

    getTimerTextSize(text) {
      const { s } = this.screenMetrics;
      if (text.length >= 8) return s(0.092);
      if (text.length >= 7) return s(0.105);
      return s(0.145);
    },

    showStartOverlay() {
      const { width, height, centerX, centerY, s } = this.screenMetrics;
      setScrollLock({ lock: true });

      this.startBgWidget = hmUI.createWidget(hmUI.widget.FILL_RECT, {
        x: 0,
        y: 0,
        w: width,
        h: height,
        color: COLORS.bg,
      });

      const startSize = s(0.46);
      this.startBtnWidget = hmUI.createWidget(hmUI.widget.BUTTON, {
        x: centerX - Math.round(startSize / 2),
        y: centerY - Math.round(startSize / 2),
        w: startSize,
        h: startSize,
        radius: Math.round(startSize / 2),
        normal_color: COLORS.startBg,
        press_color: COLORS.startPress,
        color: COLORS.startText,
        text: "СТАРТ",
        text_size: s(0.068),
        click_func: () => {
          this.playHaptic("single");
          this.handleStartPress();
        },
      });
    },

    removeStartOverlay() {
      if (this.startBtnWidget !== undefined && this.startBtnWidget !== null) {
        hmUI.deleteWidget(this.startBtnWidget);
        this.startBtnWidget = null;
      }
      if (this.startBgWidget !== undefined && this.startBgWidget !== null) {
        hmUI.deleteWidget(this.startBgWidget);
        this.startBgWidget = null;
      }
    },

    handleStartPress() {
      this.removeStartOverlay();

      const now = Date.now();
      this.state.isActive = true;
      this.state.isPaused = false;
      this.state.workoutElapsedMs = 0;
      this.state.swRunning = false;
      this.state.swElapsedMs = 0;
      this.state.lastTickMs = now;

      this.refreshTimersUI();
      this.refreshPauseButtonUI();
      this.activateSession();
      this.persistSnapshot(now, true);
    },

    activateSession() {
      const { width, height, centerY, s } = this.screenMetrics;

      setScrollLock({ lock: false });
      setScrollMode({
        mode: SCROLL_MODE_SWIPER,
        options: {
          height,
          count: 2,
        },
      });

      if (!this.pageIndicator) {
        this.pageIndicator = hmUI.createWidget(hmUI.widget.PAGE_INDICATOR, {
          x: width - s(0.055),
          y: centerY - s(0.05),
          w: s(0.03),
          h: s(0.10),
          align_h: hmUI.align.CENTER_H,
          v_space: s(0.015),
          horizontal: false,
          select_src: "dot_select.png",
          unselect_src: "dot_unselect.png",
        });
      }

      this.renderTouchOverlays();
      this.enableKeepAlive();
      this.startHeartRate();
      this.startTickTimer();
    },

    enableKeepAlive() {
      setWakeUpRelaunch({ relaunch: true });
      setPageBrightTime({ brightTime: MAX_BRIGHT_TIME_MS });
      pauseDropWristScreenOff({ duration: 0 });
      pausePalmScreenOff({ duration: 0 });

      onGesture({
        callback: (event) => {
          // Block horizontal swipe-back exit while keeping vertical up/down page swipe working
          if (event === GESTURE_RIGHT || event === GESTURE_LEFT) {
            return true;
          }
          return false;
        },
      });

      onKey({
        callback: (key, keyEvent) => {
          // Prevent accidental Back button exit during active workout
          if (key === KEY_BACK && keyEvent === KEY_EVENT_CLICK) {
            return true;
          }
          return false;
        },
      });
    },

    disableKeepAlive() {
      setWakeUpRelaunch({ relaunch: false });
      resetPageBrightTime();
      resetDropWristScreenOff();
      resetPalmScreenOff();
      offGesture();
      offKey();
    },

    startHeartRate() {
      if (!this.heartRateSensor) {
        this.heartRateSensor = new HeartRate();
      }

      const lastVal = this.heartRateSensor.getLast();
      if (lastVal > 0 && this.state.currentHr === 0) {
        this.applyHeartRate(lastVal);
      }

      if (!this.hrCallback) {
        this.hrCallback = () => {
          const val = this.heartRateSensor.getCurrent();
          if (val > 0) {
            this.applyHeartRate(val);
          }
        };
        this.heartRateSensor.onCurrentChange(this.hrCallback);
      }
    },

    stopHeartRate() {
      if (this.heartRateSensor && this.hrCallback) {
        this.heartRateSensor.offCurrentChange(this.hrCallback);
        this.hrCallback = null;
      }
    },

    applyHeartRate(hr) {
      const zoneIdx = getHrZoneIndex(hr);
      const zone = HR_ZONES[zoneIdx];
      this.state.currentHr = hr;
      this.state.activeZoneIdx = zoneIdx;

      if (this.hrWidget) {
        this.hrWidget.setProperty(hmUI.prop.MORE, {
          text: String(hr),
          color: zone.color,
        });
      }

      this.renderHrGauge(hr, zoneIdx);
    },

    renderHrGauge(hr, zoneIdx) {
      if (!this.gaugeCanvas || !this.badgeWidget) return;
      const g = this.gaugeGeometry;
      const { s } = this.screenMetrics;
      const safeIdx = zoneIdx >= 0 && zoneIdx < HR_ZONES.length ? zoneIdx : 0;
      const zone = HR_ZONES[safeIdx];

      if (this.drawnZoneIdx !== safeIdx) {
        this.gaugeCanvas.clear({
          x: 0,
          y: 0,
          w: g.width,
          h: g.gaugeH,
        });

        HR_ZONES.forEach((z, idx) => {
          const thickness = idx === safeIdx ? g.activeThickness : g.thinThickness;
          const points = createArcSegmentPoints(
            g.ringCX,
            g.ringCY - g.gaugeTopY,
            g.outerR - thickness,
            g.outerR,
            z.start,
            z.end,
            12
          );
          this.gaugeCanvas.drawPoly({
            data_array: points,
            color: z.color,
          });
        });

        const midAngleRad = (((zone.start + zone.end) / 2) * Math.PI) / 180;
        const badgeR = g.outerR - Math.round(g.activeThickness / 2);
        const badgeX = Math.round(g.ringCX + badgeR * Math.cos(midAngleRad));
        const badgeY = Math.round(g.ringCY + badgeR * Math.sin(midAngleRad));

        this.badgeWidget.setProperty(hmUI.prop.MORE, {
          x: badgeX - Math.round(g.badgeW / 2),
          y: badgeY - Math.round(g.badgeH / 2) + s(0.003),
          w: g.badgeW,
          h: g.badgeH,
          text: hr > 0 ? String(hr) : "--",
          color: zone.badgeText,
        });

        this.drawnZoneIdx = safeIdx;
      } else {
        this.badgeWidget.setProperty(hmUI.prop.TEXT, hr > 0 ? String(hr) : "--");
      }
    },

    startTickTimer() {
      if (this.tickTimerId) {
        clearInterval(this.tickTimerId);
      }
      const now = Date.now();
      this.state.lastTickMs = now;
      this.lastPersistMs = now;
      this.tickTimerId = setInterval(() => {
        this.onTick();
      }, 200);
    },

    stopTickTimer() {
      if (this.tickTimerId) {
        clearInterval(this.tickTimerId);
        this.tickTimerId = null;
      }
    },

    syncElapsedToNow(now) {
      if (!this.state.isActive) return;
      const dt = Math.max(0, now - (this.state.lastTickMs || now));
      this.state.lastTickMs = now;

      if (!this.state.isPaused) {
        this.state.workoutElapsedMs += dt;
        if (this.state.swRunning) {
          this.state.swElapsedMs += dt;
        }
      }
    },

    onTick() {
      if (!this.state.isActive) return;
      const now = Date.now();
      this.syncElapsedToNow(now);
      this.refreshTimersUI();

      if (now - (this.lastPersistMs || 0) >= 1000) {
        this.persistSnapshot(now, false);
      }
    },

    refreshTimersUI() {
      const workoutText = formatDuration(this.state.workoutElapsedMs / 1000);
      if (this.workoutWidget && workoutText !== this.lastWorkoutText) {
        this.lastWorkoutText = workoutText;
        const nextSize = this.getTimerTextSize(workoutText);
        if (nextSize !== this.lastWorkoutSize) {
          this.lastWorkoutSize = nextSize;
          this.workoutWidget.setProperty(hmUI.prop.MORE, {
            text: workoutText,
            text_size: nextSize,
          });
        } else {
          this.workoutWidget.setProperty(hmUI.prop.TEXT, workoutText);
        }
      }

      const swText = formatDuration(this.state.swElapsedMs / 1000);
      if (this.swWidget && swText !== this.lastSwText) {
        this.lastSwText = swText;
        const nextSize = this.getTimerTextSize(swText);
        if (nextSize !== this.lastSwSize) {
          this.lastSwSize = nextSize;
          this.swWidget.setProperty(hmUI.prop.MORE, {
            text: swText,
            text_size: nextSize,
          });
        } else {
          this.swWidget.setProperty(hmUI.prop.TEXT, swText);
        }
      }
    },

    renderPauseButton() {
      if (!this.ctrlBtnGeometry) return;
      if (this.pauseBtnWidget !== undefined && this.pauseBtnWidget !== null) {
        hmUI.deleteWidget(this.pauseBtnWidget);
        this.pauseBtnWidget = null;
      }
      const g = this.ctrlBtnGeometry;
      const paused = this.state.isPaused;
      this.pauseBtnWidget = hmUI.createWidget(hmUI.widget.BUTTON, {
        x: g.x,
        y: g.pauseY,
        w: g.w,
        h: g.h,
        radius: g.radius,
        normal_color: paused ? COLORS.resumeBg : COLORS.pauseBg,
        press_color: paused ? COLORS.resumePress : COLORS.pausePress,
        color: COLORS.pauseText,
        text: paused ? "Продолжить" : "Пауза",
        text_size: g.textSize,
        click_func: () => {
          if (!this.state.isActive) return;
          this.playHaptic("single");
          this.toggleWorkoutPause();
        },
      });
    },

    refreshPauseButtonUI() {
      this.renderPauseButton();
    },

    playHaptic(kind = "single") {
      if (!this.vibrator) {
        this.vibrator = new Vibrator();
        this.vibratorTypes = this.vibrator.getType();
      }

      const vt = this.vibratorTypes;
      if (kind === "double") {
        this.vibrator.start([
          { type: vt.CONTINUOUS, duration: 45 },
          { type: vt.PAUSE, duration: 35 },
          { type: vt.CONTINUOUS, duration: 45 },
        ]);
      } else {
        this.vibrator.start([{ type: vt.CONTINUOUS, duration: 45 }]);
      }
    },

    restartStopwatch() {
      const now = Date.now();
      this.syncElapsedToNow(now);
      this.state.swElapsedMs = 0;
      this.state.swRunning = true;
      this.refreshTimersUI();
      this.persistSnapshot(now, true);
    },

    pauseOrResetStopwatch() {
      const now = Date.now();
      this.syncElapsedToNow(now);
      if (this.state.swRunning) {
        this.state.swRunning = false;
      } else {
        this.state.swElapsedMs = 0;
      }
      this.refreshTimersUI();
      this.persistSnapshot(now, true);
    },

    resetStopwatch() {
      const now = Date.now();
      this.syncElapsedToNow(now);
      this.state.swRunning = false;
      this.state.swElapsedMs = 0;
      this.refreshTimersUI();
      this.persistSnapshot(now, true);
    },

    toggleWorkoutPause() {
      const now = Date.now();
      this.syncElapsedToNow(now);
      this.state.isPaused = !this.state.isPaused;
      this.refreshTimersUI();
      this.refreshPauseButtonUI();
      this.persistSnapshot(now, true);

      if (!this.state.isPaused) {
        swipeToIndex({
          index: 0,
          animation: SCROLL_ANIMATION_SMOOTH,
        });
      }
    },

    stopWorkout() {
      this.stopTickTimer();
      this.stopHeartRate();
      this.disableKeepAlive();

      this.state.isActive = false;
      this.state.isPaused = false;
      this.state.workoutElapsedMs = 0;
      this.state.swRunning = false;
      this.state.swElapsedMs = 0;
      this.state.currentHr = 0;
      this.state.activeZoneIdx = 0;
      this.state.restoredFromStorage = false;

      if (this.storage) {
        this.storage.removeKey(STORAGE_KEY);
      }

      this.refreshTimersUI();
      this.refreshPauseButtonUI();
      if (this.hrWidget) {
        this.hrWidget.setProperty(hmUI.prop.MORE, {
          text: "--",
          color: HR_ZONES[0].color,
        });
      }
      this.renderHrGauge(0, 0);

      if (this.pageIndicator !== undefined && this.pageIndicator !== null) {
        hmUI.deleteWidget(this.pageIndicator);
        this.pageIndicator = null;
      }

      swipeToIndex({
        index: 0,
        animation: SCROLL_ANIMATION_NONE,
      });

      this.showStartOverlay();
    },

    buildSnapshot(now) {
      return {
        isActive: this.state.isActive,
        isPaused: this.state.isPaused,
        workoutElapsedMs: this.state.workoutElapsedMs,
        swRunning: this.state.swRunning,
        swElapsedMs: this.state.swElapsedMs,
        lastHr: this.state.currentHr,
        snapshotMs: now,
      };
    },

    persistSnapshot(now, force) {
      if (!this.storage || !this.state.isActive) return;
      if (force || !this.storage.isBusy()) {
        this.lastPersistMs = now;
        this.storage.setKey(STORAGE_KEY, this.buildSnapshot(now));
      }
    },

    onDestroy() {
      this.stopTickTimer();
      this.stopHeartRate();
      if (this.vibrator) {
        this.vibrator.stop();
      }

      if (this.state.isActive) {
        const now = Date.now();
        this.syncElapsedToNow(now);
        if (this.storage) {
          this.storage.setKey(STORAGE_KEY, this.buildSnapshot(now));
          this.storage.saveAndQuit();
        }
        offGesture();
        offKey();
      } else {
        if (this.storage) {
          this.storage.saveAndQuit();
        }
      }
    },
  })
);
