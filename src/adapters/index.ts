import { scannerAdapterRegistry } from './ScannerAdapter';
import { NucleiAdapter } from './nuclei/NucleiAdapter';
import { SemgrepAdapter } from './semgrep/SemgrepAdapter';
import { GitleaksAdapter } from './gitleaks/GitleaksAdapter';
import { HarAdapter } from './har/HarAdapter';

// Register core open-source tool adapters
scannerAdapterRegistry.register(new NucleiAdapter());
scannerAdapterRegistry.register(new SemgrepAdapter());
scannerAdapterRegistry.register(new GitleaksAdapter());
scannerAdapterRegistry.register(new HarAdapter());

export * from './ScannerAdapter';
export * from './nuclei/NucleiAdapter';
export * from './semgrep/SemgrepAdapter';
export * from './gitleaks/GitleaksAdapter';
export * from './har/HarAdapter';
