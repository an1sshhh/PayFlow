const mongoose = require('mongoose');

/**
 * Schema Analyzer Service
 * Extracts field types and metadata from Mongoose schemas
 * Returns accurate type mappings for MIS config reference data
 */

class SchemaAnalyzerService {
  /**
   * Extract field type information from a Mongoose schema
   * @param {Object} model - Mongoose model
   * @returns {Object} Field type mapping { fieldName: { type, isRequired, description } }
   */
  extractFieldTypeMapping(model) {
    if (!model || !model.schema || !model.schema.paths) {
      return {};
    }

    const fieldTypeMapping = {};
    const paths = model.schema.paths;

    Object.keys(paths)
      .filter((path) => !path.includes('.')) // Exclude nested paths
      .filter((path) => !['_id', '__v', 'id'].includes(path)) // Exclude metadata fields
      .forEach((fieldPath) => {
        const schemaType = paths[fieldPath];

        // Get the field type
        const fieldType = this._getFieldType(schemaType);

        // Get if field is required
        const isRequired = schemaType?.isRequired || false;

        // Get description if available
        const description = schemaType?.options?.description || '';

        fieldTypeMapping[fieldPath] = {
          type: fieldType,
          isRequired,
          description,
        };
      });

    return fieldTypeMapping;
  }

  /**
   * Determine the type of a Mongoose schema field
   * @private
   * @param {Object} schemaType - Schema type object from schema.paths
   * @returns {String} Type name (String, Number, Date, Boolean, Object, Array, ObjectId, etc.)
   */
  _getFieldType(schemaType) {
    // Handle array types
    if (schemaType?.instance === 'Array' || Array.isArray(schemaType?.options?.type)) {
      const arrayItemType = this._getArrayItemType(schemaType);
      return arrayItemType ? `Array<${arrayItemType}>` : 'Array';
    }

    // Handle specific Mongoose types
    const instance = schemaType?.instance;

    switch (instance) {
      case 'String':
        return 'String';
      case 'Number':
        return 'Number';
      case 'Date':
        return 'Date';
      case 'Boolean':
        return 'Boolean';
      case 'ObjectId':
        return 'ObjectId';
      case 'Object':
      case 'Mixed':
        return 'Object';
      case 'Decimal128':
        return 'Decimal';
      case 'Buffer':
        return 'Buffer';
      case 'Map':
        return 'Map';
      default:
        // Fallback: check the constructor name
        if (schemaType?.constructor?.name === 'SchemaType') {
          return 'String'; // Default fallback
        }
        return 'Object';
    }
  }

  /**
   * Get the item type for array fields
   * @private
   * @param {Object} schemaType - Schema type object
   * @returns {String|null} Item type or null
   */
  _getArrayItemType(schemaType) {
    if (!schemaType) return null;

    // Check if the array has a type definition
    const arrayType = schemaType?.options?.type;

    if (Array.isArray(arrayType) && arrayType.length > 0) {
      const itemSchema = arrayType[0];

      if (typeof itemSchema === 'object' && itemSchema.type) {
        return this._getFieldType(itemSchema);
      }

      if (typeof itemSchema === 'function') {
        return this._getFieldTypeFromConstructor(itemSchema);
      }
    }

    // Check schemaType.schema for nested schema arrays
    if (schemaType?.schema) {
      return 'Object';
    }

    return null;
  }

  /**
   * Get field type from a constructor function
   * @private
   * @param {Function} constructor - Type constructor
   * @returns {String} Type name
   */
  _getFieldTypeFromConstructor(constructor) {
    switch (constructor) {
      case String:
        return 'String';
      case Number:
        return 'Number';
      case Date:
        return 'Date';
      case Boolean:
        return 'Boolean';
      case Object:
        return 'Object';
      case Buffer:
        return 'Buffer';
      case mongoose.Schema.Types.ObjectId:
        return 'ObjectId';
      default:
        return 'Object';
    }
  }

  /**
   * Extract top-level field names from schema (for backward compatibility)
   * @param {Object} model - Mongoose model
   * @returns {Array} Field names sorted alphabetically
   */
  extractSchemaFields(model) {
    if (!model || !model.schema || !model.schema.paths) {
      return [];
    }

    return Object.keys(model.schema.paths)
      .filter((path) => !path.includes('.'))
      .filter((path) => !['_id', '__v', 'id'].includes(path))
      .sort();
  }

  /**
   * Merge multiple field type mappings
   * @param {...Object} mappings - Field type mapping objects to merge
   * @returns {Object} Merged field type mapping with deduplication
   */
  mergeFieldTypeMappings(...mappings) {
    const merged = {};

    mappings.forEach((mapping) => {
      if (mapping && typeof mapping === 'object') {
        Object.assign(merged, mapping);
      }
    });

    return merged;
  }

  /**
   * Get combined field type mapping for multiple models
   * @param {Array} models - Array of Mongoose models
   * @returns {Object} Combined field type mapping
   */
  getCombinedFieldTypeMapping(models) {
    const combined = {};

    models.forEach((model) => {
      const mapping = this.extractFieldTypeMapping(model);
      Object.assign(combined, mapping);
    });

    return combined;
  }

  /**
   * Format field type mapping for API response
   * Returns in format: { fieldName: { type: 'String', isRequired: true, description: '...' } }
   * @param {Object} fieldTypeMapping - Raw field type mapping
   * @returns {Object} Formatted field type mapping
   */
  formatFieldTypeMapping(fieldTypeMapping) {
    const formatted = {};

    Object.entries(fieldTypeMapping).forEach(([fieldName, fieldInfo]) => {
      formatted[fieldName] = {
        type: fieldInfo.type || 'String',
        isRequired: fieldInfo.isRequired || false,
        description: fieldInfo.description || '',
      };
    });

    return formatted;
  }
}

module.exports = new SchemaAnalyzerService();
