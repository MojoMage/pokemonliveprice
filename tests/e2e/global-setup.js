import { writeFakeCameraVideo } from './fake-camera.js';
import { FAKE_VIDEO } from '../../playwright.config.js';

export default function globalSetup() {
  writeFakeCameraVideo(FAKE_VIDEO);
}
